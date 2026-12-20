import { AsyncLocalStorage } from 'node:async_hooks'
import { remember } from '@epic-web/remember'

type CloseEventStream = () => void

export type EventStreamMeta = {
	userId: string
	householdId?: string
}

export function createEventStreamRegistry({
	maxPerUser = 5,
	maxTotal = 50,
}: {
	maxPerUser?: number
	maxTotal?: number
} = {}) {
	const active = new Map<CloseEventStream, EventStreamMeta | undefined>()
	const byUser = new Map<string, CloseEventStream[]>()
	let closing = false

	function closeSafely(close: CloseEventStream) {
		try {
			close()
		} catch (error) {
			console.error('Failed to close event stream during shutdown', error)
		}
	}

	function removeEntry(close: CloseEventStream) {
		const entryMeta = active.get(close)
		if (!active.delete(close)) return false
		if (entryMeta?.userId) {
			const list = byUser.get(entryMeta.userId)
			if (list) {
				const idx = list.indexOf(close)
				if (idx !== -1) list.splice(idx, 1)
				if (list.length === 0) byUser.delete(entryMeta.userId)
			}
		}
		return true
	}

	function evictOldestForUser(userId: string) {
		const list = byUser.get(userId)
		if (!list) return
		while (list.length >= maxPerUser) {
			const oldest = list[0]!
			removeEntry(oldest)
			closeSafely(oldest)
		}
	}

	function canAccept(meta?: EventStreamMeta) {
		if (closing) return true
		const userCount = meta?.userId ? (byUser.get(meta.userId)?.length ?? 0) : 0
		const evictCount =
			meta?.userId && userCount >= maxPerUser ? userCount - maxPerUser + 1 : 0
		return active.size - evictCount < maxTotal
	}

	return {
		canAccept,
		register(close: CloseEventStream, meta?: EventStreamMeta) {
			if (closing) {
				closeSafely(close)
				return () => false
			}
			if (!canAccept(meta)) {
				closeSafely(close)
				return () => false
			}
			if (meta?.userId) {
				evictOldestForUser(meta.userId)
			}
			active.set(close, meta)
			if (meta?.userId) {
				let list = byUser.get(meta.userId)
				if (!list) {
					list = []
					byUser.set(meta.userId, list)
				}
				list.push(close)
			}
			return () => removeEntry(close)
		},
		closeAll() {
			closing = true
			const streams = [...active.keys()]
			active.clear()
			byUser.clear()
			for (const close of streams) closeSafely(close)
		},
	}
}

// The custom HTTP server imports this source module while React Router serves
// a Vite-built copy. `remember` stores the registry on globalThis so both
// module instances close the same streams in production.
const eventStreamRegistry = remember(
	'eventStreamRegistry',
	createEventStreamRegistry,
)

export function canAcceptEventStream(meta?: EventStreamMeta) {
	return eventStreamRegistry.canAccept(meta)
}

export function registerEventStream(
	close: CloseEventStream,
	meta?: EventStreamMeta,
) {
	return eventStreamRegistry.register(close, meta)
}

export function closeEventStreams() {
	eventStreamRegistry.closeAll()
}

const disconnectSignalStorage = remember(
	'eventStreamDisconnectSignal',
	() => new AsyncLocalStorage<AbortSignal>(),
)

export function runWithDisconnectSignal<T>(
	signal: AbortSignal,
	fn: () => T,
): T {
	return disconnectSignalStorage.run(signal, fn)
}

export function getRequestDisconnectSignal(): AbortSignal | undefined {
	return disconnectSignalStorage.getStore()
}
