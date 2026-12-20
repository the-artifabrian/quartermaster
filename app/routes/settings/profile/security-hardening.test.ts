import { RouterContextProvider } from 'react-router'
import * as setCookieParser from 'set-cookie-parser'
import { describe, expect, test } from 'vitest'
import { verifiedTimeKey } from '#app/routes/_auth/login.server.ts'
import { requireRecentVerification } from '#app/routes/_auth/verify.server.ts'
import { webauthnUserHandle } from '#app/routes/_auth/webauthn/utils.server.ts'
import { getSessionExpirationDate } from '#app/utils/auth.server.ts'
import { prisma } from '#app/utils/db.server.ts'
import { authSessionStorage } from '#app/utils/session.server.ts'
import { generateTOTP } from '#app/utils/totp.server.ts'
import { createUser } from '#tests/db-utils.ts'
import {
	BASE_URL,
	convertSetCookieToCookie,
	getSessionCookieHeader,
} from '#tests/utils.ts'
import { action as profileAction } from './index.tsx'
import { action as passkeysAction } from './passkeys.tsx'
import { twoFAVerificationType } from './two-factor/_layout.tsx'
import { action as disableTwoFAAction } from './two-factor/disable.tsx'
import { action as enableTwoFAAction } from './two-factor/index.tsx'
import {
	action as verifyTwoFAAction,
	loader as verifyTwoFALoader,
	twoFAVerifyVerificationType,
} from './two-factor/verify.tsx'
import '#tests/setup/db-setup.ts'

function routeArgs(request: Request, pattern: string) {
	return {
		request,
		params: {},
		pattern,
		url: new URL(request.url),
		context: new RouterContextProvider(),
	}
}

async function createUserSession({
	twoFA = false,
	verifiedTime,
}: {
	twoFA?: boolean
	verifiedTime?: number
} = {}) {
	const user = await prisma.user.create({
		data: createUser(),
		select: { id: true, email: true },
	})
	if (twoFA) {
		const { otp: _otp, ...config } = await generateTOTP()
		await prisma.verification.create({
			data: { ...config, type: twoFAVerificationType, target: user.id },
		})
	}
	const session = await prisma.session.create({
		data: { expirationDate: getSessionExpirationDate(), userId: user.id },
		select: { id: true, expirationDate: true },
	})
	let cookie = await getSessionCookieHeader(session)
	if (verifiedTime !== undefined) {
		const authSession = await authSessionStorage.getSession(cookie)
		authSession.set(verifiedTimeKey, verifiedTime)
		cookie = convertSetCookieToCookie(
			await authSessionStorage.commitSession(authSession),
		)
	}
	return { user, session, cookie }
}

async function expectRedirectToVerify(promise: Promise<unknown>) {
	const thrown = await promise.then(
		() => null,
		(error: unknown) => error,
	)
	expect(thrown).toBeInstanceOf(Response)
	const location = new URL(
		(thrown as Response).headers.get('location')!,
		BASE_URL,
	)
	expect(location.pathname).toBe('/verify')
}

describe('settings security hardening', () => {
	test('2FA user with stale verified-time cannot delete account and is redirected to /verify', async () => {
		const staleTime = Date.now() - 3 * 60 * 60 * 1000
		const { user, cookie } = await createUserSession({
			twoFA: true,
			verifiedTime: staleTime,
		})

		await expectRedirectToVerify(
			profileAction(
				routeArgs(
					new Request(`${BASE_URL}/settings/profile`, {
						method: 'POST',
						headers: { cookie },
						body: new URLSearchParams({ intent: 'delete-data' }),
					}),
					'/settings/profile',
				),
			),
		)

		expect(
			await prisma.user.findUnique({ where: { id: user.id } }),
		).not.toBeNull()
	})

	test('2FA user with recent verified-time can delete account', async () => {
		const { user, cookie } = await createUserSession({
			twoFA: true,
			verifiedTime: Date.now(),
		})

		const response = await profileAction(
			routeArgs(
				new Request(`${BASE_URL}/settings/profile`, {
					method: 'POST',
					headers: { cookie },
					body: new URLSearchParams({ intent: 'delete-data' }),
				}),
				'/settings/profile',
			),
		)

		expect(response).toBeInstanceOf(Response)
		expect(await prisma.user.findUnique({ where: { id: user.id } })).toBeNull()
	})

	test('2FA user with stale verified-time cannot delete a passkey and is redirected to /verify', async () => {
		const staleTime = Date.now() - 3 * 60 * 60 * 1000
		const { user, cookie } = await createUserSession({
			twoFA: true,
			verifiedTime: staleTime,
		})
		const passkey = await prisma.passkey.create({
			data: {
				id: Buffer.from(`pk-${user.id}`).toString('base64url'),
				aaguid: '00000000-0000-0000-0000-000000000000',
				publicKey: Buffer.from([1, 2, 3]),
				userId: user.id,
				webauthnUserId: webauthnUserHandle(user.id),
				counter: 0,
				deviceType: 'multiDevice',
				backedUp: true,
			},
		})

		await expectRedirectToVerify(
			passkeysAction(
				routeArgs(
					new Request(`${BASE_URL}/settings/profile/passkeys`, {
						method: 'POST',
						headers: { cookie },
						body: new URLSearchParams({
							intent: 'delete',
							passkeyId: passkey.id,
						}),
					}),
					'/settings/profile/passkeys',
				),
			),
		)

		expect(
			await prisma.passkey.findUnique({ where: { id: passkey.id } }),
		).not.toBeNull()
	})

	test('deleting a nonexistent passkey succeeds idempotently instead of throwing P2025', async () => {
		const { cookie } = await createUserSession()
		const response = await passkeysAction(
			routeArgs(
				new Request(`${BASE_URL}/settings/profile/passkeys`, {
					method: 'POST',
					headers: { cookie },
					body: new URLSearchParams({
						intent: 'delete',
						passkeyId: 'does-not-exist',
					}),
				}),
				'/settings/profile/passkeys',
			),
		)
		expect(response.status).toBe(200)
		expect(await response.json()).toEqual({ status: 'success' })
	})

	test('disabling 2FA twice does not throw P2025', async () => {
		const { user, cookie } = await createUserSession({
			twoFA: true,
			verifiedTime: Date.now(),
		})
		const first = await disableTwoFAAction(
			routeArgs(
				new Request(`${BASE_URL}/settings/profile/two-factor/disable`, {
					method: 'POST',
					headers: { cookie },
					body: new URLSearchParams({ intent: 'disable' }),
				}),
				'/settings/profile/two-factor/disable',
			),
		)
		expect(first.status).toBe(302)
		expect(
			await prisma.verification.findUnique({
				where: {
					target_type: { type: twoFAVerificationType, target: user.id },
				},
			}),
		).toBeNull()

		const second = await disableTwoFAAction(
			routeArgs(
				new Request(`${BASE_URL}/settings/profile/two-factor/disable`, {
					method: 'POST',
					headers: { cookie },
					body: new URLSearchParams({ intent: 'disable' }),
				}),
				'/settings/profile/two-factor/disable',
			),
		)
		expect(second.status).toBe(302)
	})

	test('starting 2FA setup sets a future expiresAt', async () => {
		const { user, cookie } = await createUserSession()
		const before = Date.now()
		const response = await enableTwoFAAction(
			routeArgs(
				new Request(`${BASE_URL}/settings/profile/two-factor`, {
					method: 'POST',
					headers: { cookie },
					body: new URLSearchParams({ intent: 'enable' }),
				}),
				'/settings/profile/two-factor',
			),
		)
		expect(response.headers.get('location')).toBe(
			'/settings/profile/two-factor/verify',
		)
		const row = await prisma.verification.findUniqueOrThrow({
			where: {
				target_type: { type: twoFAVerifyVerificationType, target: user.id },
			},
			select: { expiresAt: true },
		})
		expect(row.expiresAt).toBeInstanceOf(Date)
		expect(row.expiresAt!.getTime()).toBeGreaterThan(before + 29 * 60 * 1000)
		expect(row.expiresAt!.getTime()).toBeLessThanOrEqual(
			Date.now() + 31 * 60 * 1000,
		)
	})

	test('starting 2FA setup when 2FA is already enabled creates no 2fa-verify row', async () => {
		const { user, cookie } = await createUserSession({ twoFA: true })
		const response = await enableTwoFAAction(
			routeArgs(
				new Request(`${BASE_URL}/settings/profile/two-factor`, {
					method: 'POST',
					headers: { cookie },
					body: new URLSearchParams({ intent: 'enable' }),
				}),
				'/settings/profile/two-factor',
			),
		)
		expect(response.headers.get('location')).toBe(
			'/settings/profile/two-factor',
		)
		expect(
			await prisma.verification.findUnique({
				where: {
					target_type: { type: twoFAVerifyVerificationType, target: user.id },
				},
			}),
		).toBeNull()
	})

	test('expired 2fa-verify redirects in loader and cannot be promoted in action', async () => {
		const { user, cookie } = await createUserSession()
		const { otp, ...config } = await generateTOTP()
		await prisma.verification.create({
			data: {
				...config,
				type: twoFAVerifyVerificationType,
				target: user.id,
				expiresAt: new Date(Date.now() - 1000),
			},
		})

		const loaderResult = await verifyTwoFALoader(
			routeArgs(
				new Request(`${BASE_URL}/settings/profile/two-factor/verify`, {
					headers: { cookie },
				}),
				'/settings/profile/two-factor/verify',
			),
		)
		expect(loaderResult).toBeInstanceOf(Response)
		expect((loaderResult as Response).headers.get('location')).toBe(
			'/settings/profile/two-factor',
		)

		const actionResult = await verifyTwoFAAction(
			routeArgs(
				new Request(`${BASE_URL}/settings/profile/two-factor/verify`, {
					method: 'POST',
					headers: { cookie },
					body: new URLSearchParams({ intent: 'verify', code: otp }),
				}),
				'/settings/profile/two-factor/verify',
			),
		)
		expect(actionResult).not.toBeInstanceOf(Response)
		expect(
			await prisma.verification.findUnique({
				where: {
					target_type: { type: twoFAVerificationType, target: user.id },
				},
			}),
		).toBeNull()
	})

	test('completing 2FA clears expiresAt and stamps verified-time on the session cookie', async () => {
		const { user, cookie } = await createUserSession()
		const { otp, ...config } = await generateTOTP()
		await prisma.verification.create({
			data: {
				...config,
				type: twoFAVerifyVerificationType,
				target: user.id,
				expiresAt: new Date(Date.now() + 30 * 60 * 1000),
			},
		})

		const before = Date.now()
		const response = await verifyTwoFAAction(
			routeArgs(
				new Request(`${BASE_URL}/settings/profile/two-factor/verify`, {
					method: 'POST',
					headers: { cookie },
					body: new URLSearchParams({ intent: 'verify', code: otp }),
				}),
				'/settings/profile/two-factor/verify',
			),
		)
		expect(response).toBeInstanceOf(Response)
		expect((response as Response).headers.get('location')).toBe(
			'/settings/profile/two-factor',
		)

		const saved = await prisma.verification.findUniqueOrThrow({
			where: {
				target_type: { type: twoFAVerificationType, target: user.id },
			},
			select: { expiresAt: true },
		})
		expect(saved.expiresAt).toBeNull()

		const sessionSetCookie = (response as Response).headers
			.getSetCookie()
			.find((c) => c.startsWith('en_session='))
		expect(sessionSetCookie).toBeTruthy()
		const parsed = setCookieParser.parseString(sessionSetCookie!)
		expect(parsed).not.toBeNull()
		expect(parsed!.expires).toBeUndefined()
		const nextCookie = convertSetCookieToCookie(sessionSetCookie!)
		const nextSession = await authSessionStorage.getSession(nextCookie)
		expect(nextSession.get(verifiedTimeKey)).toBeGreaterThanOrEqual(before)

		// The freshly enabled 2FA session passes requireRecentVerification immediately.
		await expect(
			requireRecentVerification(
				new Request(`${BASE_URL}/settings/profile/passkeys`, {
					headers: { cookie: nextCookie },
				}),
			),
		).resolves.toBeUndefined()
	})

	test('completing 2FA when 2FA is already enabled cleans up 2fa-verify without throwing P2002', async () => {
		const { user, cookie } = await createUserSession({ twoFA: true })
		const { otp, ...config } = await generateTOTP()
		await prisma.verification.create({
			data: {
				...config,
				type: twoFAVerifyVerificationType,
				target: user.id,
				expiresAt: new Date(Date.now() + 30 * 60 * 1000),
			},
		})

		const response = await verifyTwoFAAction(
			routeArgs(
				new Request(`${BASE_URL}/settings/profile/two-factor/verify`, {
					method: 'POST',
					headers: { cookie },
					body: new URLSearchParams({ intent: 'verify', code: otp }),
				}),
				'/settings/profile/two-factor/verify',
			),
		)
		expect(response).toBeInstanceOf(Response)
		expect((response as Response).headers.get('location')).toBe(
			'/settings/profile/two-factor',
		)
		expect(
			await prisma.verification.findUnique({
				where: {
					target_type: { type: twoFAVerifyVerificationType, target: user.id },
				},
			}),
		).toBeNull()
	})
})
