import { expect, test, vi } from 'vitest'

const SILENCE_LIMIT_MS = 75_000

class FakeEventSource {
	static instances: FakeEventSource[] = []
	readonly listeners = new Map<string, Array<(event: MessageEvent) => void>>()
	closed = false

	constructor(readonly url: string) {
		FakeEventSource.instances.push(this)
	}

	addEventListener(type: string, listener: (event: MessageEvent) => void) {
		this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener])
	}

	close() {
		this.closed = true
	}

	emit(type: string, data = '{}') {
		for (const listener of this.listeners.get(type) ?? []) {
			listener(new MessageEvent(type, { data }))
		}
	}
}

let pollRequests: string[]

/** Fake timers, a fake EventSource and a fake poll endpoint, for one test. */
function fakeNetwork() {
	vi.useFakeTimers()
	vi.resetModules()
	FakeEventSource.instances = []
	pollRequests = []
	vi.stubGlobal('EventSource', FakeEventSource)
	vi.stubGlobal('fetch', async (url: string) => {
		pollRequests.push(url)
		return Response.json({ events: [] })
	})
	// Reconnect at the start of the 3-5 s jitter window.
	vi.spyOn(Math, 'random').mockReturnValue(0)
	return {
		[Symbol.dispose]() {
			vi.useRealTimers()
			vi.unstubAllGlobals()
		},
	}
}

async function subscribe() {
	const { subscribeToHouseholdEvents } =
		await import('./household-event-source.client.tsx')
	return subscribeToHouseholdEvents(() => {})
}

function streams() {
	return FakeEventSource.instances
}

test('a stream silent for 75 s is closed, polled, and reconnected once', async () => {
	using _network = fakeNetwork()
	await subscribe()
	streams()[0]!.emit('open')
	pollRequests.length = 0

	await vi.advanceTimersByTimeAsync(SILENCE_LIMIT_MS - 1)
	expect(streams()[0]!.closed).toBe(false)
	await vi.advanceTimersByTimeAsync(1)
	expect(streams()[0]!.closed).toBe(true)
	expect(streams()).toHaveLength(1)

	await vi.advanceTimersByTimeAsync(3000)
	expect(streams()).toHaveLength(2)
	expect(streams()[1]!.closed).toBe(false)

	// The replacement has not opened yet, so the polling fallback is running.
	await vi.advanceTimersByTimeAsync(30_000)
	expect(pollRequests).toHaveLength(1)
	expect(pollRequests[0]).toMatch(/^\/resources\/household-events-poll\?since=/)
	expect(streams()).toHaveLength(2)
})

test('an error from the stream the watchdog closed does not open another', async () => {
	using _network = fakeNetwork()
	await subscribe()
	streams()[0]!.emit('open')

	await vi.advanceTimersByTimeAsync(SILENCE_LIMIT_MS)
	streams()[0]!.emit('error')
	await vi.advanceTimersByTimeAsync(5000)
	streams()[1]!.emit('open')
	await vi.advanceTimersByTimeAsync(10_000)

	expect(streams()).toHaveLength(2)
	expect(streams()[1]!.closed).toBe(false)
})

test('keepalives every 30 s keep the stream open', async () => {
	using _network = fakeNetwork()
	await subscribe()
	streams()[0]!.emit('open')
	pollRequests.length = 0

	for (let elapsed = 0; elapsed < 5 * 60_000; elapsed += 30_000) {
		await vi.advanceTimersByTimeAsync(30_000)
		streams()[0]!.emit('keepalive')
	}

	expect(streams()).toHaveLength(1)
	expect(streams()[0]!.closed).toBe(false)
	expect(pollRequests).toEqual([])
})

test('activity keeps the stream open as a keepalive does', async () => {
	using _network = fakeNetwork()
	await subscribe()
	streams()[0]!.emit('open')
	const event = JSON.stringify({
		id: 'event-1',
		createdAt: new Date().toISOString(),
		payload: {},
	})

	await vi.advanceTimersByTimeAsync(60_000)
	streams()[0]!.emit('activity', event)
	await vi.advanceTimersByTimeAsync(60_000)

	expect(streams()).toHaveLength(1)
	expect(streams()[0]!.closed).toBe(false)
})

test('a stream that never opens is replaced after 75 s', async () => {
	using _network = fakeNetwork()
	await subscribe()

	await vi.advanceTimersByTimeAsync(SILENCE_LIMIT_MS + 3000)

	expect(streams()[0]!.closed).toBe(true)
	expect(streams()).toHaveLength(2)
})

test('after the last listener leaves, silence opens no stream', async () => {
	using _network = fakeNetwork()
	const unsubscribe = await subscribe()
	streams()[0]!.emit('open')
	unsubscribe()
	pollRequests.length = 0

	await vi.advanceTimersByTimeAsync(SILENCE_LIMIT_MS * 2)

	expect(streams()).toHaveLength(1)
	expect(streams()[0]!.closed).toBe(true)
	expect(pollRequests).toEqual([])
})

test('a stream reopened after the app was hidden gets a fresh 75 s', async () => {
	using _network = fakeNetwork()
	const visibility = new EventTarget()
	let hidden = false
	vi.stubGlobal('document', {
		get hidden() {
			return hidden
		},
		addEventListener: visibility.addEventListener.bind(visibility),
		removeEventListener: visibility.removeEventListener.bind(visibility),
	})
	const setHidden = (next: boolean) => {
		hidden = next
		visibility.dispatchEvent(new Event('visibilitychange'))
	}
	await subscribe()
	streams()[0]!.emit('open')

	await vi.advanceTimersByTimeAsync(60_000)
	setHidden(true)
	expect(streams()[0]!.closed).toBe(true)
	await vi.advanceTimersByTimeAsync(30_000)
	setHidden(false)
	expect(streams()).toHaveLength(2)
	streams()[1]!.emit('open')

	await vi.advanceTimersByTimeAsync(SILENCE_LIMIT_MS - 1)
	expect(streams()).toHaveLength(2)
	expect(streams()[1]!.closed).toBe(false)
})

test('setHouseholdEventIdentity closes old stream, clears dedup/cursor state, and reconnects', async () => {
	using _network = fakeNetwork()
	const { subscribeToHouseholdEvents, setHouseholdEventIdentity } =
		await import('./household-event-source.client.tsx')
	const received: string[] = []
	setHouseholdEventIdentity('u1-h1')
	const unsubscribe = subscribeToHouseholdEvents((event) => {
		received.push(event.id)
	})

	expect(streams()).toHaveLength(1)
	streams()[0]!.emit('open')
	streams()[0]!.emit(
		'activity',
		JSON.stringify({
			id: 'evt-shared-id',
			type: 'shopping_list_item_added',
			createdAt: '2026-12-20T12:00:00.000Z',
			payload: { name: 'Milk' },
		}),
	)
	expect(received).toEqual(['evt-shared-id'])

	// Same identity is a no-op.
	setHouseholdEventIdentity('u1-h1')
	expect(streams()).toHaveLength(1)
	expect(streams()[0]!.closed).toBe(false)

	// Switching household closes the old stream, clears seenEventIds & cursor, and opens a new stream.
	setHouseholdEventIdentity('u1-h2')
	expect(streams()[0]!.closed).toBe(true)
	expect(streams()).toHaveLength(2)
	expect(streams()[1]!.closed).toBe(false)

	streams()[1]!.emit('open')
	// Re-delivering the same event id is accepted because dedup state was cleared.
	streams()[1]!.emit(
		'activity',
		JSON.stringify({
			id: 'evt-shared-id',
			type: 'shopping_list_item_added',
			createdAt: '2026-12-20T12:01:00.000Z',
			payload: { name: 'Bread' },
		}),
	)
	expect(received).toEqual(['evt-shared-id', 'evt-shared-id'])

	// Setting identity to null closes the stream and refuses to reconnect.
	setHouseholdEventIdentity(null)
	expect(streams()[1]!.closed).toBe(true)
	expect(streams()).toHaveLength(2)

	unsubscribe()
	subscribeToHouseholdEvents(() => {})
	expect(streams()).toHaveLength(2)
})

test('an in-flight poll that resolves after an identity switch is dropped', async () => {
	using _network = fakeNetwork()
	let resolvePoll!: (res: Response) => void
	const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
		() =>
			new Promise<Response>((resolve) => {
				resolvePoll = resolve
			}),
	)

	const { subscribeToHouseholdEvents, setHouseholdEventIdentity } =
		await import('./household-event-source.client.tsx')
	const received: string[] = []
	setHouseholdEventIdentity('u1-h1')
	const unsubscribe = subscribeToHouseholdEvents((event) => {
		received.push(event.id)
	})

	streams()[0]!.emit(
		'activity',
		JSON.stringify({
			id: 'evt-1',
			type: 'shopping_list_item_added',
			createdAt: '2026-12-20T12:00:00.000Z',
			payload: { name: 'Milk' },
		}),
	)
	expect(received).toEqual(['evt-1'])

	// Trigger the watchdog (starts polling), then advance one 30s poll interval.
	await vi.advanceTimersByTimeAsync(SILENCE_LIMIT_MS + 30_000)
	expect(fetchSpy).toHaveBeenCalledTimes(1)

	// Switch household before the poll resolves.
	setHouseholdEventIdentity('u1-h2')
	resolvePoll(
		Response.json({
			events: [
				{
					id: 'evt-stale-from-h1',
					type: 'shopping_list_item_added',
					createdAt: '2026-12-20T12:00:05.000Z',
					payload: { name: 'Old item' },
				},
			],
		}),
	)
	await Promise.resolve()
	await Promise.resolve()
	await Promise.resolve()

	expect(received).toEqual(['evt-1'])
	unsubscribe()
})
