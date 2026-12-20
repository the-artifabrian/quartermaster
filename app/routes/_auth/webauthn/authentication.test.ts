import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { RouterContextProvider } from 'react-router'
import * as setCookieParser from 'set-cookie-parser'
import { expect, test, vi } from 'vitest'
import { getSessionExpirationDate, sessionKey } from '#app/utils/auth.server.ts'
import { prisma } from '#app/utils/db.server.ts'
import { authSessionStorage } from '#app/utils/session.server.ts'
import { createUser } from '#tests/db-utils.ts'
import { BASE_URL, convertSetCookieToCookie } from '#tests/utils.ts'
import { action, loader } from './authentication.ts'
import {
	getWebAuthnConfig,
	passkeyCookie,
	spendAddPasskeyChallenge,
	spendAuthPasskeyChallenge,
	webauthnUserHandle,
} from './utils.server.ts'
import '#tests/setup/db-setup.ts'

// Builds a real P-256 authenticator and COSE public key so these tests run
// straight through @simplewebauthn/server's real verifyAuthenticationResponse.
function createAuthenticator() {
	const { publicKey, privateKey } = generateKeyPairSync('ec', {
		namedCurve: 'P-256',
	})
	const jwk = publicKey.export({ format: 'jwk' })
	const x = Buffer.from(jwk.x!, 'base64url')
	const y = Buffer.from(jwk.y!, 'base64url')
	// CBOR map: { 1: 2 (EC2), 3: -7 (ES256), -1: 1 (P-256), -2: x, -3: y }
	const cosePublicKey = Buffer.concat([
		Buffer.from([0xa5]), // map(5)
		Buffer.from([0x01, 0x02]), // 1: 2
		Buffer.from([0x03, 0x26]), // 3: -7
		Buffer.from([0x20, 0x01]), // -1: 1
		Buffer.from([0x21, 0x58, x.length]),
		x, // -2: x (32 bytes)
		Buffer.from([0x22, 0x58, y.length]),
		y, // -3: y (32 bytes)
	])

	function assert({
		credentialId,
		challenge,
		origin,
		rpID,
		userVerified = true,
		counter = 0,
	}: {
		credentialId: string
		challenge: string
		origin: string
		rpID: string
		userVerified?: boolean
		counter?: number
	}) {
		const rpIdHash = createHash('sha256').update(rpID).digest()
		// Bit 0 = UP (0x01), Bit 2 = UV (0x04)
		const flags = Buffer.from([userVerified ? 0x05 : 0x01])
		const signCount = Buffer.alloc(4)
		signCount.writeUInt32BE(counter, 0)
		const authenticatorData = Buffer.concat([rpIdHash, flags, signCount])

		const clientDataJSON = Buffer.from(
			JSON.stringify({
				type: 'webauthn.get',
				challenge,
				origin,
				crossOrigin: false,
			}),
		)
		const clientDataHash = createHash('sha256').update(clientDataJSON).digest()
		const signature = sign(
			'sha256',
			Buffer.concat([authenticatorData, clientDataHash]),
			privateKey,
		)

		return {
			id: credentialId,
			rawId: credentialId,
			type: 'public-key' as const,
			clientExtensionResults: {},
			response: {
				clientDataJSON: clientDataJSON.toString('base64url'),
				authenticatorData: authenticatorData.toString('base64url'),
				signature: signature.toString('base64url'),
			},
		}
	}

	return { cosePublicKey, assert }
}

async function createUserWithPasskey(credentialId: string) {
	const authenticator = createAuthenticator()
	const user = await prisma.user.create({
		data: createUser(),
		select: { id: true },
	})
	await prisma.passkey.create({
		data: {
			id: credentialId,
			aaguid: '00000000-0000-0000-0000-000000000000',
			publicKey: authenticator.cosePublicKey,
			userId: user.id,
			webauthnUserId: webauthnUserHandle(user.id),
			counter: 0,
			deviceType: 'multiDevice',
			backedUp: true,
		},
	})
	return { user, authenticator }
}

async function startAuth() {
	const response = await loader()
	const setCookie = response.headers.get('Set-Cookie')
	expect(setCookie).toBeTruthy()
	const body = (await response.json()) as { options: { challenge: string } }
	return {
		challenge: body.options.challenge,
		cookie: convertSetCookieToCookie(setCookie!),
	}
}

function postAuth(body: unknown, cookie?: string) {
	const url = `${BASE_URL}/webauthn/authentication`
	const request = new Request(url, {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			...(cookie ? { Cookie: cookie } : {}),
		},
		body: JSON.stringify(body),
	})
	return action({
		request,
		url: new URL(url),
		params: {},
		pattern: '/webauthn/authentication',
		context: new RouterContextProvider(),
	})
}

test('replaying the same passkey assertion and challenge cookie fails even with counter 0', async () => {
	const credentialId = Buffer.from('replay-cred-1').toString('base64url')
	const { user, authenticator } = await createUserWithPasskey(credentialId)
	const { challenge, cookie } = await startAuth()
	const config = getWebAuthnConfig()
	const authResponse = authenticator.assert({
		credentialId,
		challenge,
		origin: config.origin,
		rpID: config.rpID,
		counter: 0,
	})

	const first = await postAuth(
		{ authResponse, remember: false, redirectTo: null },
		cookie,
	)
	expect(first.status).toBe(200)
	expect(await prisma.session.count({ where: { userId: user.id } })).toBe(1)

	const replay = await postAuth(
		{ authResponse, remember: false, redirectTo: null },
		cookie,
	)
	expect(replay.status).toBe(400)
	expect(await prisma.session.count({ where: { userId: user.id } })).toBe(1)
})

test('an expired auth-passkey challenge cookie is rejected even if sent by the browser', async () => {
	const credentialId = Buffer.from('expired-cred-1').toString('base64url')
	const { user, authenticator } = await createUserWithPasskey(credentialId)
	const challenge = Buffer.from('expired-challenge-value').toString('base64url')
	const expiredCookie = convertSetCookieToCookie(
		await passkeyCookie.serialize({
			purpose: 'auth-passkey',
			challenge,
			expiresAt: Date.now() - 1000,
		}),
	)
	const config = getWebAuthnConfig()
	const authResponse = authenticator.assert({
		credentialId,
		challenge,
		origin: config.origin,
		rpID: config.rpID,
	})

	const response = await postAuth(
		{ authResponse, remember: false, redirectTo: null },
		expiredCookie,
	)
	expect(response.status).toBe(400)
	expect(await prisma.session.count({ where: { userId: user.id } })).toBe(0)
})

test('an add-passkey challenge cookie is rejected for passkey login', async () => {
	const credentialId = Buffer.from('wrong-purpose-cred-1').toString('base64url')
	const { user, authenticator } = await createUserWithPasskey(credentialId)
	const challenge = Buffer.from('add-challenge-value').toString('base64url')
	const addCookie = convertSetCookieToCookie(
		await passkeyCookie.serialize({
			purpose: 'add-passkey',
			challenge,
			webauthnUserId: webauthnUserHandle(user.id),
			userId: user.id,
			expiresAt: Date.now() + 60_000,
		}),
	)
	const config = getWebAuthnConfig()
	const authResponse = authenticator.assert({
		credentialId,
		challenge,
		origin: config.origin,
		rpID: config.rpID,
	})

	const response = await postAuth(
		{ authResponse, remember: false, redirectTo: null },
		addCookie,
	)
	expect(response.status).toBe(400)
	expect(await prisma.session.count({ where: { userId: user.id } })).toBe(0)
})

test('add-passkey and auth-passkey spent challenge namespaces do not collide', () => {
	const challenge = `shared-challenge-${Date.now()}`
	const expiresAt = Date.now() + 60_000
	expect(spendAddPasskeyChallenge(challenge, expiresAt)).toBe(true)
	expect(spendAddPasskeyChallenge(challenge, expiresAt)).toBe(false)
	expect(spendAuthPasskeyChallenge(challenge, expiresAt)).toBe(true)
	expect(spendAuthPasskeyChallenge(challenge, expiresAt)).toBe(false)
})

test('passkeyCookie verifies cookies signed with a rotated secondary secret', async () => {
	const originalSecret = process.env.SESSION_SECRET
	try {
		vi.resetModules()
		vi.stubEnv('SESSION_SECRET', 'old-secret')
		const oldMod = await import('./utils.server.ts')
		const signedWithOld = convertSetCookieToCookie(
			await oldMod.passkeyCookie.serialize({
				purpose: 'auth-passkey',
				challenge: 'rotated-challenge',
				expiresAt: Date.now() + 60_000,
			}),
		)

		vi.resetModules()
		vi.stubEnv('SESSION_SECRET', 'new-secret,old-secret')
		const rotatedMod = await import('./utils.server.ts')
		const parsed = await rotatedMod.passkeyCookie.parse(signedWithOld)
		expect(parsed).toMatchObject({
			purpose: 'auth-passkey',
			challenge: 'rotated-challenge',
		})
	} finally {
		vi.unstubAllEnvs()
		process.env.SESSION_SECRET = originalSecret
		vi.resetModules()
	}
})

test('requireUserVerification rejects an unverified (UV=0) passkey assertion', async () => {
	const credentialId = Buffer.from('uv-zero-cred-1').toString('base64url')
	const { user, authenticator } = await createUserWithPasskey(credentialId)
	const { challenge, cookie } = await startAuth()
	const config = getWebAuthnConfig()
	const authResponse = authenticator.assert({
		credentialId,
		challenge,
		origin: config.origin,
		rpID: config.rpID,
		userVerified: false,
	})

	const response = await postAuth(
		{ authResponse, remember: false, redirectTo: null },
		cookie,
	)
	expect(response.status).toBe(400)
	expect(await prisma.session.count({ where: { userId: user.id } })).toBe(0)
})

test('signing in via passkey over an existing session deletes the old DB session and starts fresh', async () => {
	const credentialId = Buffer.from('fresh-session-cred-1').toString('base64url')
	const { user, authenticator } = await createUserWithPasskey(credentialId)
	const oldSession = await prisma.session.create({
		data: { expirationDate: getSessionExpirationDate(), userId: user.id },
		select: { id: true, expirationDate: true },
	})
	const oldAuthSession = await authSessionStorage.getSession()
	oldAuthSession.set(sessionKey, oldSession.id)
	oldAuthSession.set('verified-time', Date.now())
	const oldSessionCookie = convertSetCookieToCookie(
		await authSessionStorage.commitSession(oldAuthSession, {
			expires: oldSession.expirationDate,
		}),
	)

	const { challenge, cookie: challengeCookie } = await startAuth()
	const config = getWebAuthnConfig()
	const authResponse = authenticator.assert({
		credentialId,
		challenge,
		origin: config.origin,
		rpID: config.rpID,
	})

	const response = await postAuth(
		{ authResponse, remember: false, redirectTo: null },
		`${oldSessionCookie}; ${challengeCookie}`,
	)
	expect(response.status).toBe(200)

	expect(
		await prisma.session.findUnique({ where: { id: oldSession.id } }),
	).toBeNull()

	const setCookie = response.headers
		.getSetCookie()
		.find((c) => c.startsWith('en_session='))
	expect(setCookie).toBeTruthy()
	const parsedCookie = setCookieParser.parseString(setCookie!)
	expect(parsedCookie).not.toBeNull()
	expect(parsedCookie!.expires).toBeUndefined()

	const newAuthSession = await authSessionStorage.getSession(
		convertSetCookieToCookie(setCookie!),
	)
	expect(newAuthSession.get('verified-time')).toBeUndefined()
	expect(newAuthSession.get('expires')).toBeUndefined()
	const newSessionId = newAuthSession.get(sessionKey)
	expect(newSessionId).toBeTruthy()
	expect(newSessionId).not.toBe(oldSession.id)
})
