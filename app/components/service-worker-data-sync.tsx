import { useEffect, useLayoutEffect, useRef } from 'react'
import { useFetchers, useLocation, useNavigation } from 'react-router'
import { setHouseholdEventIdentity } from '#app/utils/household-event-source.client.tsx'
import { loaderCache } from '#app/utils/loader-cache.ts'

function postToServiceWorker(message: Record<string, unknown>) {
	if (typeof navigator === 'undefined' || !navigator.serviceWorker) return
	const controller = navigator.serviceWorker.controller
	if (controller) {
		controller.postMessage(message)
		return
	}
	// No controller yet (first load before the SW takes control, or the brief
	// window right after an update swaps controllers). Don't drop the message:
	// the session-isolation purges (logout / household switch) depend on it being
	// delivered, otherwise a previous session's cached shell can linger on a
	// shared device. Post to the active registration instead, which receives
	// messages even when it isn't yet controlling this page. The controllerchange
	// handler still re-sends as a backstop; the SW message handler is idempotent.
	void navigator.serviceWorker.ready
		.then((registration) => {
			registration.active?.postMessage(message)
		})
		// Only postMessage can throw here. The session and purge messages are
		// re-sent on controllerchange (see the sync effect).
		.catch(() => {})
}

let warmRequested = false

/**
 * Asks the active worker, once per page load and when the page is idle, to
 * finish putting this build's chunks in its cache. The worker starts that
 * itself after activation; this resumes a fill the browser cut short by
 * stopping the worker. A page with an update waiting skips it.
 */
function requestAssetWarm() {
	if (warmRequested || typeof navigator === 'undefined') return
	if (!navigator.serviceWorker) return
	warmRequested = true
	void navigator.serviceWorker.ready
		.then((registration) => {
			const post = () => {
				// A waiting update replaces this worker, so warming its cache is
				// wasted. Worse, in Chromium a message that reaches the outgoing
				// worker just after the update calls skipWaiting holds the new worker
				// in waiting for minutes.
				if (registration.waiting) return
				postToServiceWorker({ type: 'qm-warm-assets' })
			}
			if ('requestIdleCallback' in window) window.requestIdleCallback(post)
			else setTimeout(post, 2000)
		})
		// Warming only saves a later fetch, so a failure costs nothing.
		.catch(() => {})
}

/** Native fetch mutations use the same invalidation as Router submissions. */
export function invalidateServiceWorkerData() {
	loaderCache.clear()
	postToServiceWorker({ type: 'qm-data-invalidate' })
}

/**
 * Whether an in-flight submission (from useNavigation or a fetcher) should drop
 * the per-session `.data` cache when it finishes. True for any non-GET submission
 * EXCEPT one targeting /shopping (see the isMutating comment below). A set, non-GET
 * formMethod is what marks a submission as in flight (it clears on idle).
 */
function invalidatesDataCache(
	formMethod: string | undefined,
	formAction: string | undefined,
): boolean {
	if (formMethod == null || formMethod === 'GET') return false
	// formAction is a root-relative path (e.g. "/shopping" or "/shopping?index").
	const pathname = formAction?.split(/[?#]/)[0]
	if (pathname === '/shopping') return false
	return true
}

/**
 * Bridges the authenticated session identity to the service worker so it can
 * namespace its `.data` cache per user+household, so one household's cached
 * data is never served to another on a shared device. It also tells
 * it when to drop that cache (logout / session switch / after a mutation).
 *
 * Renders nothing; all work happens in client-only effects. The SW treats an
 * unknown namespace as network-only, so a missed message can degrade the cache
 * benefit but never leak data.
 */
export function ServiceWorkerDataSync({
	userId,
	householdId,
}: {
	userId: string | null
	householdId: string | null
}) {
	const token = userId && householdId ? `${userId}-${householdId}` : null
	const tokenRef = useRef(token)
	tokenRef.current = token

	useEffect(requestAssetWarm, [])

	// A different user or Household (or none) drops the loader cache. The
	// committed location tells the cache which loads are navigations. Layout
	// effects, so both are known before the first page's effects remember its
	// data.
	const { pathname, search } = useLocation()
	useLayoutEffect(() => {
		loaderCache.setIdentity(token)
		setHouseholdEventIdentity(token)
		loaderCache.setLocation(pathname + search)
	}, [token, pathname, search])

	// Keep the SW's cache namespace in sync with the current session. Re-send on
	// SW controllerchange and on app-resume (visibilitychange): the SW may have
	// been terminated while the PWA was backgrounded, the exact slow-nav case.
	useEffect(() => {
		const sync = () => {
			const current = tokenRef.current
			if (current) {
				postToServiceWorker({ type: 'qm-data-session', token: current })
			} else {
				postToServiceWorker({ type: 'qm-data-purge' })
			}
		}
		sync()
		const onVisibility = () => {
			if (document.visibilityState === 'visible') sync()
		}
		document.addEventListener('visibilitychange', onVisibility)
		navigator.serviceWorker?.addEventListener('controllerchange', sync)
		return () => {
			document.removeEventListener('visibilitychange', onVisibility)
			navigator.serviceWorker?.removeEventListener('controllerchange', sync)
		}
	}, [token])

	// A worker the browser restarted while this page stayed open knows no
	// session. Offline, it asks the page that sent a `.data` request before
	// giving up, and replies here on the port it sent.
	useEffect(() => {
		const onMessage = (event: MessageEvent) => {
			if (event.data?.type !== 'qm-data-session-request') return
			event.ports[0]?.postMessage({ token: tokenRef.current })
		}
		navigator.serviceWorker?.addEventListener('message', onMessage)
		return () =>
			navigator.serviceWorker?.removeEventListener('message', onMessage)
	}, [])

	// After the user's own mutations, drop the cached `.data` so a later
	// navigation never shows stale-after-write. Coarse (the whole session
	// namespace); the next navigation refills from the network.
	//
	// Shopping mutations are deliberately excluded: the next Shopping read is
	// network-first, and clearing the whole namespace on every checkbox tap would
	// needlessly evict unrelated offline fallbacks. Other mutations may affect
	// several screens, so they retain the existing coarse invalidation.
	//
	// The in-memory loader cache drops on every mutation, Shopping included: it
	// holds no offline fallbacks, and a Shopping change shows on Plan and Staples.
	// It drops when the submission starts too, so the redirect an action returns
	// is never answered from memory.
	const navigation = useNavigation()
	const fetchers = useFetchers()
	const submissions = [navigation, ...fetchers]
	const isMutating = submissions.some((s) =>
		invalidatesDataCache(s.formMethod, s.formAction),
	)
	const isSubmitting = submissions.some(
		(s) => s.formMethod != null && s.formMethod !== 'GET',
	)
	const wasMutating = useRef(false)
	const wasSubmitting = useRef(false)
	useEffect(() => {
		if (wasMutating.current && !isMutating) {
			postToServiceWorker({ type: 'qm-data-invalidate' })
		}
		wasMutating.current = isMutating
	}, [isMutating])
	useEffect(() => {
		if (wasSubmitting.current !== isSubmitting) loaderCache.clear()
		wasSubmitting.current = isSubmitting
	}, [isSubmitting])

	return null
}
