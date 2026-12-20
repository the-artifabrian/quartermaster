import {
	generateAuthenticationOptions,
	verifyAuthenticationResponse,
} from '@simplewebauthn/server'
import { getSessionExpirationDate, sessionKey } from '#app/utils/auth.server.ts'
import { prisma } from '#app/utils/db.server.ts'
import { unknownPasskeyError } from '#app/utils/passkeys.ts'
import { authSessionStorage } from '#app/utils/session.server.ts'
import { handleNewSession } from '../login.server.ts'
import { type Route } from './+types/authentication.ts'
import {
	AuthPasskeyChallengeSchema,
	PasskeyLoginBodySchema,
	authPasskeyWindowMs,
	getWebAuthnConfig,
	passkeyCookie,
	spendAuthPasskeyChallenge,
} from './utils.server.ts'

export async function loader() {
	const config = getWebAuthnConfig()
	const options = await generateAuthenticationOptions({
		rpID: config.rpID,
		userVerification: 'preferred',
	})

	const cookieHeader = await passkeyCookie.serialize(
		AuthPasskeyChallengeSchema.parse({
			purpose: 'auth-passkey',
			challenge: options.challenge,
			expiresAt: Date.now() + authPasskeyWindowMs,
		}),
		{ maxAge: authPasskeyWindowMs / 1000 },
	)

	return Response.json({ options }, { headers: { 'Set-Cookie': cookieHeader } })
}

export async function action({ request }: Route.ActionArgs) {
	const cookieHeader = request.headers.get('Cookie')
	const cookie = AuthPasskeyChallengeSchema.safeParse(
		await passkeyCookie.parse(cookieHeader),
	)
	const deletePasskeyCookie = await passkeyCookie.serialize('', { maxAge: 0 })
	try {
		if (
			!cookie.success ||
			cookie.data.expiresAt < Date.now() ||
			!spendAuthPasskeyChallenge(cookie.data.challenge, cookie.data.expiresAt)
		) {
			throw new Error('Authentication challenge not found')
		}
		const { challenge } = cookie.data

		const body = await request.json()
		const result = PasskeyLoginBodySchema.safeParse(body)
		if (!result.success) {
			throw new Error('Invalid authentication response')
		}
		const { authResponse, remember, redirectTo } = result.data

		const passkey = await prisma.passkey.findUnique({
			where: { id: authResponse.id },
			include: { user: true },
		})
		if (!passkey) {
			// A 404 tells the page to have the browser forget this passkey.
			return Response.json(
				{ status: 'error', error: unknownPasskeyError } as const,
				{ status: 404, headers: { 'Set-Cookie': deletePasskeyCookie } },
			)
		}

		const config = getWebAuthnConfig()

		const verification = await verifyAuthenticationResponse({
			response: authResponse,
			expectedChallenge: challenge,
			expectedOrigin: config.origin,
			expectedRPID: config.rpID,
			requireUserVerification: true,
			credential: {
				id: authResponse.id,
				publicKey: passkey.publicKey,
				counter: Number(passkey.counter),
			},
		})

		if (!verification.verified) {
			throw new Error('Authentication verification failed')
		}

		// Update the authenticator's counter in the DB to the newest count
		await prisma.passkey.update({
			where: { id: passkey.id },
			data: { counter: BigInt(verification.authenticationInfo.newCounter) },
		})

		const oldSessionId = (
			await authSessionStorage.getSession(request.headers.get('cookie'))
		).get(sessionKey)

		const session = await prisma.$transaction(async (tx) => {
			if (typeof oldSessionId === 'string' && oldSessionId) {
				await tx.session.deleteMany({ where: { id: oldSessionId } })
			}
			return tx.session.create({
				select: { id: true, expirationDate: true, userId: true },
				data: {
					expirationDate: getSessionExpirationDate(),
					userId: passkey.userId,
				},
			})
		})

		const response = await handleNewSession(
			{
				request,
				session,
				remember,
				redirectTo: redirectTo ?? undefined,
			},
			{ headers: { 'Set-Cookie': deletePasskeyCookie } },
		)

		return Response.json(
			{
				status: 'success',
				location: response.headers.get('Location'),
			},
			{ headers: response.headers },
		)
	} catch (error) {
		if (error instanceof Response) throw error

		return Response.json(
			{
				status: 'error',
				error: error instanceof Error ? error.message : 'Verification failed',
			} as const,
			{ status: 400, headers: { 'Set-Cookie': deletePasskeyCookie } },
		)
	}
}
