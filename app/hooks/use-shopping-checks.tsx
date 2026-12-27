import { useEffect, useSyncExternalStore } from 'react'
import { haptic } from '#app/utils/shell-bridge.ts'
import { type DisplayShoppingItem } from '#app/utils/shopping-optimistic.ts'
import { shoppingOutboxManager } from '#app/utils/shopping-outbox-manager.ts'

type Item = DisplayShoppingItem

/**
 * Durable Shopping checkbox work backed by the IndexedDB outbox. Pending and
 * queued checks survive tab switches, app backgrounding, and filtering/hiding
 * rows, and auto-flush on `online` and `visibilitychange`.
 */
export function useShoppingChecks(serverItems: Item[], listId: string) {
	useSyncExternalStore(
		shoppingOutboxManager.subscribe,
		shoppingOutboxManager.getVersion,
		shoppingOutboxManager.getVersion,
	)

	useEffect(() => {
		shoppingOutboxManager.setActiveListId(listId)
		shoppingOutboxManager.reconcileServerItems(listId, serverItems)
	}, [serverItems, listId])

	const pendingEntries = shoppingOutboxManager.getPendingChecks(listId)
	const pendingById = new Map(
		pendingEntries.map((entry) => [entry.entry.itemId, entry]),
	)

	const items = serverItems.flatMap((item) => {
		const pending = pendingById.get(item.id)
		const known = shoppingOutboxManager.getConfirmedItem(item.id)
		const current = pending
			? pending.entry.itemSnapshot
			: known === null
				? null
				: known && known.checkVersion > item.checkVersion
					? known
					: item
		return current
			? [
					{
						...current,
						checked: pending?.entry.desiredChecked ?? current.checked,
					},
				]
			: []
	})

	for (const pending of pendingEntries) {
		if (!items.some((item) => item.id === pending.entry.itemId)) {
			items.push({
				...pending.entry.itemSnapshot,
				checked: pending.entry.desiredChecked,
			})
		}
	}

	// Keep the existing unchecked/checked alphabetical ordering after a local
	// confirmation, without moving a row merely because its unconfirmed check
	// was tapped.
	items.sort(
		(a, b) =>
			Number(pendingById.get(a.id)?.entry.itemSnapshot.checked ?? a.checked) -
				Number(
					pendingById.get(b.id)?.entry.itemSnapshot.checked ?? b.checked,
				) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }),
	)

	return {
		items,
		pendingIds: pendingEntries.map((p) => p.entry.itemId),
		notices: shoppingOutboxManager.getNotices(listId),
		dismissNotices: () => shoppingOutboxManager.clearNotices(listId),
		state: (id: string) => pendingById.get(id)?.status,
		/** Whether the row's check is saved checked: a check still out doesn't count. */
		savedChecked: (item: Item) =>
			pendingById.get(item.id)?.entry.itemSnapshot.checked ?? item.checked,
		toggle(item: Item) {
			if (item.id.startsWith('optimistic:') || item.id.startsWith('queued:')) {
				return
			}
			haptic('selection')
			shoppingOutboxManager.toggleCheck(item)
		},
		retry(id: string) {
			shoppingOutboxManager.retryCheck(id)
		},
	}
}
