import { RouterContextProvider } from 'react-router'
import { describe, expect, test } from 'vitest'
import { getSessionExpirationDate } from '#app/utils/auth.server.ts'
import { prisma } from '#app/utils/db.server.ts'
import { createUser } from '#tests/db-utils.ts'
import { SAFARI_UA } from '#tests/native-shell.ts'
import { BASE_URL, getSessionCookieHeader } from '#tests/utils.ts'
import { action } from './transcribe.tsx'
import '#tests/setup/db-setup.ts'

async function signedInProUser() {
	return prisma.session.create({
		data: {
			expirationDate: getSessionExpirationDate(),
			user: {
				create: {
					...createUser(),
					subscription: { create: { tier: 'pro' } },
				},
			},
		},
		select: { id: true, userId: true },
	})
}

describe('/resources/transcribe upload limits', () => {
	test('oversized (>5 MB) audio upload returns 400 JSON instead of throwing 500', async () => {
		const session = await signedInProUser()
		const formData = new FormData()
		const oversized = new File(
			[new Uint8Array(5 * 1024 * 1024 + 1)],
			'clip.webm',
			{ type: 'audio/webm' },
		)
		formData.set('audio', oversized)

		const response = await action({
			request: new Request(`${BASE_URL}/resources/transcribe`, {
				method: 'POST',
				headers: {
					cookie: await getSessionCookieHeader(session),
					'User-Agent': SAFARI_UA,
				},
				body: formData,
			}),
			params: {},
			context: new RouterContextProvider(),
			pattern: '/resources/transcribe',
			url: new URL(`${BASE_URL}/resources/transcribe`),
		})

		expect(response.init?.status).toBe(400)
		expect(response.data).toEqual({
			error: 'Recording is too long. Try a shorter clip.',
			items: [],
			transcription: null,
		})
	})
})
