import { RouterContextProvider } from 'react-router'
import { afterEach, describe, expect, test, vi } from 'vitest'
import {
	closeEventStreams,
	runWithDisconnectSignal,
} from '#app/utils/event-streams.server.ts'
import * as householdEvents from '#app/utils/household-events.server.ts'
import { createSignedInHousehold } from '#tests/db-utils.ts'
import { getSessionCookieHeader, BASE_URL } from '#tests/utils.ts'
import { loader } from './household-events.tsx'
import '#tests/setup/db-setup.ts'

const LOADER_ARGS_BASE = {
	params: {},
	context: new RouterContextProvider(),
	pattern: '/resources/household-events',
	url: new URL(`${BASE_URL}/resources/household-events`),
}

const setupUser = () => createSignedInHousehold({ tier: 'pro' })

async function makeStream() {
	const user = await setupUser()
	const cookie = await getSessionCookieHeader(user)
	const response = (await loader({
		...LOADER_ARGS_BASE,
		request: new Request(`${BASE_URL}/resources/household-events`, {
			headers: { cookie },
		}),
	})) as Response
	return { response, householdId: user.householdId, userId: user.userId }
}

function busListeners(householdId: string) {
	return householdEvents.householdEventBus.listenerCount(
		`household:${householdId}`,
	)
}

afterEach(() => {
	vi.useRealTimers()
})

describe('household-events SSE loader', () => {
	test('streams a connected event and unsubscribes when the consumer cancels', async () => {
		const { response, householdId } = await makeStream()
		expect(busListeners(householdId)).toBe(1)

		const reader = response.body!.getReader()
		const { value } = await reader.read()
		expect(new TextDecoder().decode(value)).toContain('event: connected')

		await reader.cancel()
		expect(busListeners(householdId)).toBe(0)
	})

	test('cleans up a zombie stream whose consumer never drains', async () => {
		// The disconnect-without-abort case: the client is gone but neither
		// request.signal 'abort' nor cancel() ever fires, and nobody reads.
		vi.useFakeTimers()
		const { householdId } = await makeStream()
		expect(busListeners(householdId)).toBe(1)

		// First keepalive lands in the undrained queue.
		await vi.advanceTimersByTimeAsync(30_000)
		expect(busListeners(householdId)).toBe(1)

		// Next tick sees the queue never drained and tears everything down.
		await vi.advanceTimersByTimeAsync(30_000)
		expect(busListeners(householdId)).toBe(0)
	})

	test('keeps a draining consumer subscribed until the lifetime cap, then ends the stream', async () => {
		vi.useFakeTimers()
		const { response, householdId } = await makeStream()
		const reader = response.body!.getReader()
		await reader.read() // connected

		// Nine keepalive ticks (t=30s..270s), drained promptly each time.
		for (let i = 0; i < 9; i++) {
			await vi.advanceTimersByTimeAsync(30_000)
			await reader.read()
			expect(busListeners(householdId)).toBe(1)
		}

		// Ticks at t=300s and t=330s: the second crosses MAX_LIFETIME_MS and
		// closes the stream so the client re-connects with a fresh request.
		await vi.advanceTimersByTimeAsync(60_000)
		expect(busListeners(householdId)).toBe(0)
		await reader.read() // keepalive from the t=300s tick
		const { done } = await reader.read()
		expect(done).toBe(true)
	})

	test('opening more than 5 streams for one user evicts the oldest and keeps listener count bounded', async () => {
		const user = await setupUser()
		const cookie = await getSessionCookieHeader(user)
		const streams: Array<{
			response: Response
			reader: ReadableStreamDefaultReader<Uint8Array>
		}> = []
		for (let i = 0; i < 6; i++) {
			const response = (await loader({
				...LOADER_ARGS_BASE,
				request: new Request(`${BASE_URL}/resources/household-events`, {
					headers: { cookie },
				}),
			})) as Response
			expect(response.status).toBe(200)
			const reader = response.body!.getReader()
			await reader.read() // connected
			streams.push({ response, reader })
		}

		expect(busListeners(user.householdId)).toBe(5)
		expect(await streams[0]!.reader.read()).toEqual({
			done: true,
			value: undefined,
		})

		for (let i = 1; i < streams.length; i++) {
			await streams[i]!.reader.cancel()
		}
		expect(busListeners(user.householdId)).toBe(0)
	})

	test('rejects a new user with 503 Retry-After once 50 total streams are active', async () => {
		vi.useFakeTimers()
		const opened: Array<{
			householdId: string
			reader: ReadableStreamDefaultReader<Uint8Array>
		}> = []

		// 10 distinct users × 5 streams each = 50 active streams.
		for (let u = 0; u < 10; u++) {
			const user = await setupUser()
			const cookie = await getSessionCookieHeader(user)
			for (let s = 0; s < 5; s++) {
				const response = (await loader({
					...LOADER_ARGS_BASE,
					request: new Request(`${BASE_URL}/resources/household-events`, {
						headers: { cookie },
					}),
				})) as Response
				expect(response.status).toBe(200)
				const reader = response.body!.getReader()
				await reader.read()
				opened.push({ householdId: user.householdId, reader })
			}
		}

		const timersAtCap = vi.getTimerCount()
		const overflowUser = await setupUser()
		const overflowCookie = await getSessionCookieHeader(overflowUser)
		const rejected = (await loader({
			...LOADER_ARGS_BASE,
			request: new Request(`${BASE_URL}/resources/household-events`, {
				headers: { cookie: overflowCookie },
			}),
		})) as Response

		expect(rejected.status).toBe(503)
		expect(rejected.headers.get('Retry-After')).toBe('5')
		expect(busListeners(overflowUser.householdId)).toBe(0)
		expect(vi.getTimerCount()).toBe(timersAtCap)

		for (const entry of opened) {
			await entry.reader.cancel()
		}
		expect(vi.getTimerCount()).toBe(0)
	})

	test('cleans up immediately when the request disconnect signal aborts', async () => {
		vi.useFakeTimers()
		const disconnectController = new AbortController()
		const { response, householdId } = await runWithDisconnectSignal(
			disconnectController.signal,
			() => makeStream(),
		)
		const reader = response.body!.getReader()
		await reader.read() // connected
		expect(busListeners(householdId)).toBe(1)
		expect(vi.getTimerCount()).toBe(1)

		disconnectController.abort()

		expect(busListeners(householdId)).toBe(0)
		expect(vi.getTimerCount()).toBe(0)
		expect(await reader.read()).toEqual({ done: true, value: undefined })
	})

	test('returns 204 without opening a stream when the disconnect signal is already aborted', async () => {
		vi.useFakeTimers()
		const disconnectController = new AbortController()
		disconnectController.abort()

		const { response, householdId } = await runWithDisconnectSignal(
			disconnectController.signal,
			() => makeStream(),
		)

		expect(response.status).toBe(204)
		expect(busListeners(householdId)).toBe(0)
		expect(vi.getTimerCount()).toBe(0)
	})

	// The registry intentionally remains closed once shutdown begins, so this
	// process-terminal behavior belongs last in the file.
	test('closes the stream when the server begins shutting down', async () => {
		vi.useFakeTimers()
		const { response, householdId } = await makeStream()
		const reader = response.body!.getReader()
		await reader.read()
		expect(busListeners(householdId)).toBe(1)

		closeEventStreams()

		expect(busListeners(householdId)).toBe(0)
		expect(await reader.read()).toEqual({ done: true, value: undefined })

		const lateStream = await makeStream()
		const lateReader = lateStream.response.body!.getReader()
		expect(busListeners(lateStream.householdId)).toBe(0)
		expect(new TextDecoder().decode((await lateReader.read()).value)).toContain(
			'event: connected',
		)
		expect(await lateReader.read()).toEqual({ done: true, value: undefined })
		expect(vi.getTimerCount()).toBe(0)
	})
})
