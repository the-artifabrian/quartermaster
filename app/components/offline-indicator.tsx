import { useEffect, useSyncExternalStore } from 'react'
import { useLocation } from 'react-router'
import { toast } from 'sonner'

function subscribe(callback: () => void) {
	window.addEventListener('online', callback)
	window.addEventListener('offline', callback)
	return () => {
		window.removeEventListener('online', callback)
		window.removeEventListener('offline', callback)
	}
}

function getSnapshot() {
	return navigator.onLine
}

function getServerSnapshot() {
	return true
}

const TOAST_ID = 'offline-indicator'
/**
 * Whether this component showed the notice and has not dismissed it since,
 * even if the × closed it. Outside the component, so a remount knows.
 */
let shown = false

/** Whether the browser reports a network; true during server rendering. */
export function useIsOnline() {
	return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)
}

function isShoppingPath(pathname: string) {
	const normalized =
		pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname
	return normalized === '/shopping'
}

export function OfflineIndicator() {
	const isOnline = useIsOnline()
	const { pathname } = useLocation()
	const suppressToast = isShoppingPath(pathname)

	useEffect(() => {
		if (!isOnline && !suppressToast) {
			toast.warning("You're offline", {
				id: TOAST_ID,
				description:
					'Shopping checks and adds will sync when you reconnect. Other changes won’t save.',
				duration: Infinity,
			})
			shown = true
		} else if (shown) {
			// Only a notice that was shown: Sonner applies a dismiss a frame or
			// two later, so one sent as the page hydrates online would close a
			// notice opened right after it.
			toast.dismiss(TOAST_ID)
			shown = false
		}
	}, [isOnline, suppressToast])

	return null
}
