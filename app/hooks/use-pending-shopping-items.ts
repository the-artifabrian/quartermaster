// Rows from adds still in flight or queued offline, shown before the server answers.
import { useSyncExternalStore } from 'react'
import { useFetchers } from 'react-router'
import { parseShoppingHorizon } from '#app/utils/shopping-horizon.ts'
import {
	type DisplayShoppingItem,
	makeOptimisticShoppingItem,
} from '#app/utils/shopping-optimistic.ts'
import { shoppingOutboxManager } from '#app/utils/shopping-outbox-manager.ts'

export type PendingShoppingItem = DisplayShoppingItem & {
	queuedKey?: string
}

/**
 * Optimistically render items from in-flight `add` / `bulk-add` submissions and
 * durable queued offline quick-adds so newly added items appear instantly and
 * survive tab switches until synced.
 */
export function usePendingShoppingItems(listId: string): PendingShoppingItem[] {
	useSyncExternalStore(
		shoppingOutboxManager.subscribe,
		shoppingOutboxManager.getVersion,
		shoppingOutboxManager.getVersion,
	)

	const fetchers = useFetchers()
	const pending: PendingShoppingItem[] = []

	for (const queued of shoppingOutboxManager.getQueuedAdds(listId)) {
		pending.push({
			...makeOptimisticShoppingItem({
				name: queued.name,
				quantity: queued.quantity,
				unit: queued.unit,
				listId,
				horizon: queued.horizon,
			}),
			queuedKey: queued.key,
		})
	}

	for (const fetcher of fetchers) {
		if (fetcher.state === 'idle' || !fetcher.formData) continue
		const intent = fetcher.formData.get('intent')
		if (intent === 'add') {
			const name = String(fetcher.formData.get('name') ?? '')
			if (!name.trim()) continue
			pending.push(
				makeOptimisticShoppingItem({
					name,
					quantity: fetcher.formData.get('quantity') as string | null,
					unit: fetcher.formData.get('unit') as string | null,
					listId,
					horizon: parseShoppingHorizon(fetcher.formData.get('horizon')),
				}),
			)
		} else if (intent === 'bulk-add') {
			const raw = fetcher.formData.get('items')
			const horizon = parseShoppingHorizon(fetcher.formData.get('horizon'))
			if (typeof raw !== 'string') continue
			try {
				const items = JSON.parse(raw) as Array<{
					name?: string
					quantity?: string
					unit?: string
				}>
				for (const item of items) {
					if (!item?.name?.trim()) continue
					pending.push(
						makeOptimisticShoppingItem({
							name: item.name,
							quantity: item.quantity ?? null,
							unit: item.unit ?? null,
							listId,
							horizon,
						}),
					)
				}
			} catch {
				// Ignore malformed bulk payloads. The server rejects them too.
			}
		}
	}
	return pending
}
