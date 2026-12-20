import {
	canAcceptEventStream,
	getRequestDisconnectSignal,
	registerEventStream,
} from '#app/utils/event-streams.server.ts'
import {
	householdEventBus,
	type HouseholdEventData,
} from '#app/utils/household-events.server.ts'
import { requireUserWithHousehold } from '#app/utils/household.server.ts'
import { type Route } from './+types/household-events.ts'

const KEEPALIVE_INTERVAL_MS = 30_000
const MAX_LIFETIME_MS = 5 * 60 * 1000

export async function loader({ request }: Route.LoaderArgs) {
	const { userId, householdId } = await requireUserWithHousehold(request)
	const disconnectSignal = getRequestDisconnectSignal()
	if (request.signal.aborted || disconnectSignal?.aborted) {
		return new Response(null, { status: 204 })
	}
	if (!canAcceptEventStream({ userId, householdId })) {
		return new Response('Too many active connections', {
			status: 503,
			headers: { 'Retry-After': '5' },
		})
	}

	let cleanup = () => {}
	let unregisterShutdown = () => false

	const stream = new ReadableStream({
		start(controller) {
			const encoder = new TextEncoder()
			const startedAt = Date.now()
			let closed = false
			let keepalive: ReturnType<typeof setInterval> | undefined

			cleanup = () => {
				if (closed) return
				closed = true
				unregisterShutdown()
				clearInterval(keepalive)
				householdEventBus.off(`household:${householdId}`, onEvent)
				// Sever the signal → closure edge too: the adapter can retain the
				// request long after we're done, and this listener would keep the
				// whole closure graph reachable through it.
				request.signal.removeEventListener('abort', cleanup)
				disconnectSignal?.removeEventListener('abort', cleanup)
				try {
					controller.close()
				} catch {
					// Already closed
				}
			}
			function send(data: string) {
				if (closed) return
				try {
					controller.enqueue(encoder.encode(data))
				} catch {
					cleanup()
				}
			}

			send('event: connected\ndata: {}\n\n')

			// server/app.ts bridges client disconnects into disconnectSignal on
			// both Bun and Node so closed streams tear down immediately. The
			// keepalive doubles as a backstop liveness probe in case a proxy or
			// runtime swallows a disconnect: a gone consumer stops draining
			// (desiredSize stays negative), and the lifetime cap bounds anything
			// the probe can't see. EventSource reconnects transparently after
			// either close.
			keepalive = setInterval(() => {
				const stale = (controller.desiredSize ?? 0) < 0
				const expired = Date.now() - startedAt > MAX_LIFETIME_MS
				if (stale || expired) {
					cleanup()
					return
				}
				send('event: keepalive\ndata: {}\n\n')
			}, KEEPALIVE_INTERVAL_MS)

			function onEvent(event: HouseholdEventData) {
				send(`event: activity\ndata: ${JSON.stringify(event)}\n\n`)
			}

			householdEventBus.on(`household:${householdId}`, onEvent)

			request.signal.addEventListener('abort', cleanup)
			disconnectSignal?.addEventListener('abort', cleanup, { once: true })
			if (request.signal.aborted || disconnectSignal?.aborted) {
				cleanup()
				return
			}

			// Register last: shutdown may already be in progress, in which case the
			// registry invokes cleanup immediately. All resources must exist first.
			unregisterShutdown = registerEventStream(cleanup, { userId, householdId })
		},
		cancel() {
			cleanup()
		},
	})

	return new Response(stream, {
		headers: {
			'Content-Type': 'text/event-stream',
			'Cache-Control': 'no-cache',
			Connection: 'keep-alive',
		},
	})
}
