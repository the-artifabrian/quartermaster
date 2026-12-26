import { useEffect, useRef } from 'react'
import { useLocation, useRevalidator } from 'react-router'
import { shoppingOutboxManager } from '#app/utils/shopping-outbox-manager.ts'

/**
 * Keeps the durable IndexedDB Shopping outbox scoped to the signed-in user and
 * Household, clears it on logout, and auto-flushes queued checks and quick-adds
 * when connectivity or app visibility returns.
 */
export function ShoppingOutboxSync({
	userId,
	householdId,
}: {
	userId: string | null
	householdId: string | null
}) {
	const { pathname } = useLocation()
	const revalidator = useRevalidator()
	const latest = useRef({ pathname, revalidator })
	latest.current = { pathname, revalidator }
	const pendingAddRevalidateRef = useRef(false)

	useEffect(() => {
		if (userId && householdId) {
			void shoppingOutboxManager.setScope({ userId, householdId })
		} else {
			void shoppingOutboxManager.clearOnLogout()
		}
	}, [userId, householdId])

	useEffect(() => {
		const onOnline = () => {
			void shoppingOutboxManager.flush({ reason: 'online' })
		}
		const onVisibility = () => {
			if (document.visibilityState === 'visible') {
				void shoppingOutboxManager.flush({ reason: 'visibility' })
			}
		}
		window.addEventListener('online', onOnline)
		document.addEventListener('visibilitychange', onVisibility)
		return () => {
			window.removeEventListener('online', onOnline)
			document.removeEventListener('visibilitychange', onVisibility)
		}
	}, [])

	useEffect(() => {
		return shoppingOutboxManager.onAddFlushed(() => {
			if (latest.current.pathname !== '/shopping') return
			if (latest.current.revalidator.state === 'idle') {
				pendingAddRevalidateRef.current = false
				void latest.current.revalidator.revalidate()
			} else {
				pendingAddRevalidateRef.current = true
			}
		})
	}, [])

	useEffect(() => {
		if (
			pendingAddRevalidateRef.current &&
			pathname === '/shopping' &&
			revalidator.state === 'idle'
		) {
			pendingAddRevalidateRef.current = false
			void revalidator.revalidate()
		}
	}, [pathname, revalidator.state, revalidator])

	return null
}
