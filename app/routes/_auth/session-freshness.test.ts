import { parseWithZod } from '@conform-to/zod/v4'
import { RouterContextProvider } from 'react-router'
import * as setCookieParser from 'set-cookie-parser'
import { expect, test } from 'vitest'
import { twoFAVerificationType } from '#app/routes/settings/profile/two-factor/_layout.tsx'
import {
	getPasswordHash,
	getSessionExpirationDate,
	sessionKey,
} from '#app/utils/auth.server.ts'
import { prisma } from '#app/utils/db.server.ts'
import { authSessionStorage } from '#app/utils/session.server.ts'
import { generateTOTP } from '#app/utils/totp.server.ts'
import { verifySessionStorage } from '#app/utils/verification.server.ts'
import { createUser, ensureUserRole } from '#tests/db-utils.ts'
import { BASE_URL, convertSetCookieToCookie } from '#tests/utils.ts'
import { handleNewSession, handleVerification } from './login.server.ts'
import { action as onboardingAction } from './onboarding/index.tsx'
import { handleVerification as handleResetHandOff } from './reset-password.server.ts'
import { action as resetPasswordAction } from './reset-password.tsx'
import { type VerifyFunctionArgs } from './verify.server.ts'
import { VerifySchema } from './verify.tsx'
import '#tests/setup/db-setup.ts'
import '#tests/setup/mocks-setup.ts'

function routeArgs(request: Request, pattern: string) {
	return {
		request,
		params: {},
		pattern,
		url: new URL(request.url),
		context: new RouterContextProvider(),
	}
}

function getEnSessionSetCookie(response: Response) {
	const setCookie = response.headers
		.getSetCookie()
		.find((c) => c.startsWith('en_session='))
	if (!setCookie) throw new Error('Expected en_session Set-Cookie header')
	return setCookie
}

async function makeRememberedSessionCookie(
	sessionId: string | undefined,
	expires = getSessionExpirationDate(),
	verifiedTime = Date.now(),
) {
	const authSession = await authSessionStorage.getSession()
	if (sessionId) authSession.set(sessionKey, sessionId)
	authSession.set('verified-time', verifiedTime)
	return {
		expires,
		verifiedTime,
		cookie: convertSetCookieToCookie(
			await authSessionStorage.commitSession(authSession, { expires }),
		),
	}
}

async function insertUserWith2FA() {
	await ensureUserRole()
	const userData = createUser()
	const user = await prisma.user.create({
		select: { id: true, username: true },
		data: {
			...userData,
			roles: { connect: { name: 'user' } },
			password: {
				create: { hash: await getPasswordHash('correct horse battery staple') },
			},
		},
	})
	const { otp: _otp, ...config } = await generateTOTP()
	await prisma.verification.create({
		data: { type: twoFAVerificationType, target: user.id, ...config },
	})
	return user
}

test('unremembered login over an older remembered cookie has no Expires and no carried-over verified-time', async () => {
	await ensureUserRole()
	const user = await prisma.user.create({
		data: createUser(),
		select: { id: true },
	})
	const oldSession = await prisma.session.create({
		data: { userId: user.id, expirationDate: getSessionExpirationDate() },
		select: { id: true, userId: true, expirationDate: true },
	})
	const old = await makeRememberedSessionCookie(
		oldSession.id,
		oldSession.expirationDate,
		Date.now() - 10_000,
	)

	const newSession = await prisma.session.create({
		data: { userId: user.id, expirationDate: getSessionExpirationDate() },
		select: { id: true, userId: true, expirationDate: true },
	})
	const response = await handleNewSession({
		request: new Request(`${BASE_URL}/login`, {
			method: 'POST',
			headers: { Cookie: old.cookie },
		}),
		session: newSession,
		remember: false,
	})

	const setCookie = getEnSessionSetCookie(response)
	const parsed = setCookieParser.parseString(setCookie)
	expect(parsed).not.toBeNull()
	expect(parsed!.expires).toBeUndefined()
	const nextAuthSession = await authSessionStorage.getSession(
		convertSetCookieToCookie(setCookie),
	)
	expect(nextAuthSession.get('expires')).toBeUndefined()
	expect(nextAuthSession.get('verified-time')).toBeUndefined()
	expect(nextAuthSession.get(sessionKey)).toBe(newSession.id)
})

test('completing a 2FA sign-in with remember: false over an older remembered cookie issues a fresh browser-session cookie', async () => {
	const user = await insertUserWith2FA()
	const oldVerifiedTime = Date.now() - 60_000
	const old = await makeRememberedSessionCookie(
		'old-session-id',
		getSessionExpirationDate(),
		oldVerifiedTime,
	)

	const pending = await prisma.session.create({
		data: { userId: user.id, expirationDate: getSessionExpirationDate() },
		select: { id: true, userId: true, expirationDate: true },
	})
	const verifySession = await verifySessionStorage.getSession()
	verifySession.set('unverified-session-id', pending.id)
	verifySession.set('remember', false)
	const verifyCookie = convertSetCookieToCookie(
		await verifySessionStorage.commitSession(verifySession),
	)

	const body = new URLSearchParams({
		code: '123456',
		type: twoFAVerificationType,
		target: user.id,
	})
	const response = await handleVerification({
		request: new Request(`${BASE_URL}/verify`, {
			method: 'POST',
			headers: { Cookie: `${old.cookie}; ${verifyCookie}` },
			body,
		}),
		body,
		submission: parseWithZod(body, { schema: VerifySchema }),
	})
	if (!(response instanceof Response)) throw new Error('Expected redirect')

	const setCookie = getEnSessionSetCookie(response)
	const parsed = setCookieParser.parseString(setCookie)
	expect(parsed).not.toBeNull()
	expect(parsed!.expires).toBeUndefined()
	const nextAuthSession = await authSessionStorage.getSession(
		convertSetCookieToCookie(setCookie),
	)
	expect(nextAuthSession.get('expires')).toBeUndefined()
	expect(nextAuthSession.get(sessionKey)).not.toBe('old-session-id')
	expect(nextAuthSession.get('verified-time')).toBeGreaterThan(oldVerifiedTime)
})

test('reverifying an existing remembered 2FA session preserves its sessionKey and Expires', async () => {
	const user = await insertUserWith2FA()
	const existing = await prisma.session.create({
		data: { userId: user.id, expirationDate: getSessionExpirationDate() },
		select: { id: true, userId: true, expirationDate: true },
	})
	const old = await makeRememberedSessionCookie(
		existing.id,
		existing.expirationDate,
		Date.now() - 3 * 60 * 60 * 1000,
	)

	const body = new URLSearchParams({
		code: '123456',
		type: twoFAVerificationType,
		target: user.id,
	})
	const response = await handleVerification({
		request: new Request(`${BASE_URL}/verify`, {
			method: 'POST',
			headers: { Cookie: old.cookie },
			body,
		}),
		body,
		submission: parseWithZod(body, { schema: VerifySchema }),
	})
	if (!(response instanceof Response)) throw new Error('Expected redirect')

	const setCookie = getEnSessionSetCookie(response)
	const parsed = setCookieParser.parseString(setCookie)
	expect(parsed).not.toBeNull()
	expect(parsed!.expires).toBeInstanceOf(Date)
	const nextAuthSession = await authSessionStorage.getSession(
		convertSetCookieToCookie(setCookie),
	)
	expect(nextAuthSession.get(sessionKey)).toBe(existing.id)
	expect(nextAuthSession.get('verified-time')).toBeGreaterThan(old.verifiedTime)
})

test('onboarding with remember: false over a prior remembered cookie does not inherit Expires or verified-time', async () => {
	await ensureUserRole()
	const { username, name } = createUser()
	// An anonymous cookie that still carries old expires and verified-time
	// (no sessionId, so requireAnonymous lets onboarding run).
	const stale = await makeRememberedSessionCookie(undefined)
	const verifySession = await verifySessionStorage.getSession()
	verifySession.set('onboardingEmail', `${username}@example.com`)
	verifySession.set('onboardingEmailExpiresAt', Date.now() + 60_000)
	const verifyCookie = convertSetCookieToCookie(
		await verifySessionStorage.commitSession(verifySession),
	)

	const response = await onboardingAction(
		routeArgs(
			new Request(`${BASE_URL}/onboarding`, {
				method: 'POST',
				headers: { Cookie: `${stale.cookie}; ${verifyCookie}` },
				body: new URLSearchParams({
					username,
					name,
					password: 'a long and unusual passphrase',
					confirmPassword: 'a long and unusual passphrase',
					agreeToTermsOfServiceAndPrivacyPolicy: 'on',
				}),
			}),
			'/onboarding',
		),
	)
	if (!(response instanceof Response)) throw new Error('Expected redirect')

	const setCookie = getEnSessionSetCookie(response)
	const parsed = setCookieParser.parseString(setCookie)
	expect(parsed).not.toBeNull()
	expect(parsed!.expires).toBeUndefined()
	const nextAuthSession = await authSessionStorage.getSession(
		convertSetCookieToCookie(setCookie),
	)
	expect(nextAuthSession.get('expires')).toBeUndefined()
	expect(nextAuthSession.get('verified-time')).toBeUndefined()
})

test('onboarding hides password fields in validation error reply', async () => {
	await ensureUserRole()
	const verifySession = await verifySessionStorage.getSession()
	verifySession.set('onboardingEmail', `hide-${Date.now()}@example.com`)
	verifySession.set('onboardingEmailExpiresAt', Date.now() + 60_000)
	const verifyCookie = convertSetCookieToCookie(
		await verifySessionStorage.commitSession(verifySession),
	)

	const result = (await onboardingAction(
		routeArgs(
			new Request(`${BASE_URL}/onboarding`, {
				method: 'POST',
				headers: { Cookie: verifyCookie },
				body: new URLSearchParams({
					username: 'x',
					name: 'Test',
					password: 'secret-password-value',
					confirmPassword: 'different-secret-value',
				}),
			}),
			'/onboarding',
		),
	)) as { data: { result: { initialValue?: Record<string, unknown> } } }

	const serialized = JSON.stringify(result)
	expect(serialized).not.toContain('secret-password-value')
	expect(serialized).not.toContain('different-secret-value')
})

test('reset-password hides password fields in validation error reply', async () => {
	const user = await prisma.user.create({
		data: createUser(),
		select: { id: true },
	})
	const handOffResponse = await handleResetHandOff({
		submission: { status: 'success', value: { target: user.id } },
	} as unknown as VerifyFunctionArgs)
	const verifyCookie = convertSetCookieToCookie(
		(handOffResponse as Response).headers.get('set-cookie')!,
	)

	const result = await resetPasswordAction(
		routeArgs(
			new Request(`${BASE_URL}/reset-password`, {
				method: 'POST',
				headers: { Cookie: verifyCookie },
				body: new URLSearchParams({
					password: 'secret-reset-password',
					confirmPassword: 'mismatch-reset-password',
				}),
			}),
			'/reset-password',
		),
	)

	const serialized = JSON.stringify(result)
	expect(serialized).not.toContain('secret-reset-password')
	expect(serialized).not.toContain('mismatch-reset-password')
})
