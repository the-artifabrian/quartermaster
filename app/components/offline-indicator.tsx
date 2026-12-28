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

let toastSeq = 0
/**
 * ID of the offline notice currently shown, if any. Rotating IDs ensures a
 * delayed Sonner dismiss from leaving one route cannot close a fresh toast
 * opened immediately afterward on rapid route switches.
 */
let activeToastId: string | null = null

/** Whether the browser reports a network; true during server rendering. */
export function useIsOnline() {
	return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)
}

function isInlineOfflinePath(pathname: string) {
	const normalized =
		pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname
	return normalized === '/shopping' || normalized === '/staples'
}

export function OfflineIndicator() {
	const isOnline = useIsOnline()
	const { pathname } = useLocation()
	const suppressToast = isInlineOfflinePath(pathname)

	useEffect(() => {
		if (!isOnline && !suppressToast) {
			if (!activeToastId) {
				activeToastId = `offline-indicator-${++toastSeq}`
				toast.warning("You're offline", {
					id: activeToastId,
					description:
						'Shopping checks and adds will sync when you reconnect. Other changes won’t save.',
					duration: Infinity,
				})
			}
		} else if (activeToastId) {
			// Only dismiss a notice that was actually shown: Sonner applies a
			// dismiss a frame or two later.
			const idToDismiss = activeToastId
			activeToastId = null
			toast.dismiss(idToDismiss)
		}
	}, [isOnline, suppressToast])

	return null
}
