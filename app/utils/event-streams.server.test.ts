import { describe, expect, test, vi } from 'vitest'
import {
	createEventStreamRegistry,
	getRequestDisconnectSignal,
	runWithDisconnectSignal,
} from './event-streams.server.ts'

describe('event stream registry', () => {
	test('closes registered streams once and allows early unregister', () => {
		const registry = createEventStreamRegistry()
		const retained = vi.fn()
		const removed = vi.fn()
		registry.register(retained)
		const unregister = registry.register(removed)
		unregister()

		registry.closeAll()
		registry.closeAll()

		expect(retained).toHaveBeenCalledOnce()
		expect(removed).not.toHaveBeenCalled()
	})

	test('immediately closes a stream registered after shutdown starts', () => {
		const registry = createEventStreamRegistry()
		const lateStream = vi.fn()
		registry.closeAll()

		registry.register(lateStream)

		expect(lateStream).toHaveBeenCalledOnce()
	})

	test('continues closing streams when one cleanup fails', () => {
		const registry = createEventStreamRegistry()
		const error = new Error('close failed')
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
		const healthyStream = vi.fn()
		registry.register(() => {
			throw error
		})
		registry.register(healthyStream)

		registry.closeAll()

		expect(consoleError).toHaveBeenCalledWith(
			'Failed to close event stream during shutdown',
			error,
		)
		expect(healthyStream).toHaveBeenCalledOnce()
	})

	test('evicts the oldest stream when a user exceeds maxPerUser', () => {
		const registry = createEventStreamRegistry({ maxPerUser: 2, maxTotal: 5 })
		const first = vi.fn()
		const second = vi.fn()
		const third = vi.fn()

		registry.register(first, { userId: 'u1' })
		registry.register(second, { userId: 'u1' })
		registry.register(third, { userId: 'u1' })

		expect(first).toHaveBeenCalledOnce()
		expect(second).not.toHaveBeenCalled()
		expect(third).not.toHaveBeenCalled()

		registry.closeAll()
		expect(first).toHaveBeenCalledOnce()
		expect(second).toHaveBeenCalledOnce()
		expect(third).toHaveBeenCalledOnce()
	})

	test('rejects a new user when maxTotal is reached without closing existing streams', () => {
		const registry = createEventStreamRegistry({ maxPerUser: 2, maxTotal: 2 })
		const u1Stream = vi.fn()
		const u2Stream = vi.fn()
		const u3Stream = vi.fn()

		registry.register(u1Stream, { userId: 'u1' })
		registry.register(u2Stream, { userId: 'u2' })

		expect(registry.canAccept({ userId: 'u3' })).toBe(false)
		registry.register(u3Stream, { userId: 'u3' })

		expect(u1Stream).not.toHaveBeenCalled()
		expect(u2Stream).not.toHaveBeenCalled()
		expect(u3Stream).toHaveBeenCalledOnce()
	})

	test('allows a user at maxPerUser to replace their own oldest stream even at maxTotal', () => {
		const registry = createEventStreamRegistry({ maxPerUser: 2, maxTotal: 2 })
		const first = vi.fn()
		const second = vi.fn()
		const third = vi.fn()

		registry.register(first, { userId: 'u1' })
		registry.register(second, { userId: 'u1' })

		expect(registry.canAccept({ userId: 'u1' })).toBe(true)
		registry.register(third, { userId: 'u1' })

		expect(first).toHaveBeenCalledOnce()
		expect(second).not.toHaveBeenCalled()
		expect(third).not.toHaveBeenCalled()
	})

	test('cancelling a stream frees its per-user and total slots', () => {
		const registry = createEventStreamRegistry({ maxPerUser: 2, maxTotal: 2 })
		const first = vi.fn()
		const second = vi.fn()
		const third = vi.fn()

		const unregisterFirst = registry.register(first, { userId: 'u1' })
		registry.register(second, { userId: 'u1' })
		expect(registry.canAccept({ userId: 'u2' })).toBe(false)

		unregisterFirst()
		expect(registry.canAccept({ userId: 'u2' })).toBe(true)
		registry.register(third, { userId: 'u2' })

		expect(first).not.toHaveBeenCalled()
		expect(second).not.toHaveBeenCalled()
		expect(third).not.toHaveBeenCalled()
	})

	test('unregistering an evicted stream is a safe no-op and does not disturb newer streams', () => {
		const registry = createEventStreamRegistry({ maxPerUser: 1, maxTotal: 2 })
		const first = vi.fn()
		const second = vi.fn()

		const unregisterFirst = registry.register(first, { userId: 'u1' })
		registry.register(second, { userId: 'u1' })

		expect(first).toHaveBeenCalledOnce()
		expect(unregisterFirst()).toBe(false)

		registry.closeAll()
		expect(second).toHaveBeenCalledOnce()
	})
})

describe('request disconnect signal storage', () => {
	test('returns undefined outside runWithDisconnectSignal', () => {
		expect(getRequestDisconnectSignal()).toBeUndefined()
	})

	test('exposes the signal synchronously and across awaits, isolated per async context', async () => {
		const controllerA = new AbortController()
		const controllerB = new AbortController()

		const [seenA, seenB] = await Promise.all([
			runWithDisconnectSignal(controllerA.signal, async () => {
				expect(getRequestDisconnectSignal()).toBe(controllerA.signal)
				await Promise.resolve()
				return getRequestDisconnectSignal()
			}),
			runWithDisconnectSignal(controllerB.signal, async () => {
				expect(getRequestDisconnectSignal()).toBe(controllerB.signal)
				await new Promise((resolve) => setTimeout(resolve, 10))
				return getRequestDisconnectSignal()
			}),
		])

		expect(seenA).toBe(controllerA.signal)
		expect(seenB).toBe(controllerB.signal)
		expect(getRequestDisconnectSignal()).toBeUndefined()
	})
})
