import { useCallback, useRef, useState } from 'react'
import { useFetcher, useRevalidator } from 'react-router'
import { toast } from 'sonner'
import { showUndoToast } from '#app/components/undo-delete.tsx'
import { useFetcherSettled } from '#app/hooks/use-fetcher-settled.ts'
import {
	useSpeechToText,
	type TranscribedItem,
} from '#app/hooks/use-speech-to-text.ts'
import { getHouseholdClientId } from '#app/utils/household-client.tsx'
import { loaderCache } from '#app/utils/loader-cache.ts'
import { NEXT_SHOP } from '#app/utils/shopping-horizon.ts'

export type UseShoppingQuickAddOptions = {
	/** Called after a single-item quick-add settles with `status === 'success'`. */
	onItemAdded?: (data: Record<string, unknown>) => void
	/** Called when a single-item voice transcription includes a quantity or unit. */
	onShowQuantity?: () => void
	/** Called when a multi-item voice transcription is submitted for bulk add. */
	onVoiceItemsAdded?: (names: string[]) => void
}

/**
 * Shared state, fetchers, settlement handlers, and voice-to-item logic for
 * Shopping quick-add surfaces (desktop inline bar and phone add sheet).
 */
export function useShoppingQuickAdd({
	onItemAdded,
	onShowQuantity,
	onVoiceItemsAdded,
}: UseShoppingQuickAddOptions = {}) {
	// Quick-add uses fetcher so form state survives SSE-triggered revalidations
	const addFetcher = useFetcher<Record<string, unknown>>()
	const bulkAddFetcher = useFetcher()
	const moveItemsFetcher = useFetcher()
	const revalidator = useRevalidator()

	const [name, setName] = useState('')
	const [quantity, setQuantity] = useState('')
	const [unit, setUnit] = useState('')
	const [warningDismissed, setWarningDismissed] = useState(false)
	const inputRef = useRef<HTMLInputElement>(null)

	const resetForm = useCallback(() => {
		setName('')
		setQuantity('')
		setUnit('')
		setWarningDismissed(false)
	}, [])

	// Reset quick-add on success or offline queue, preserve values on warning
	useFetcherSettled(addFetcher, (data) => {
		if (data?.status === 'success' || data?.status === 'queued') {
			resetForm()
			onItemAdded?.(data)
			inputRef.current?.focus()
		}
	})

	// Revalidate after bulk-add completes so the new items appear
	useFetcherSettled(bulkAddFetcher, (answer) => {
		void revalidator.revalidate()
		const result = answer as
			| {
					addedCount?: number
					addedItemIds?: string[]
					moveItemIds?: string[]
					message?: string
			  }
			| undefined
		if (result?.message) toast.error(result.message)
		const moveItemIds = result?.moveItemIds ?? []
		const addedItemIds = result?.addedItemIds ?? []
		if (typeof result?.addedCount === 'number' && result.addedCount > 0) {
			const count = result.addedCount
			const label = `Added ${count} item${count === 1 ? '' : 's'}`
			if (addedItemIds.length > 0) {
				showUndoToast({
					key: `voice-add:${addedItemIds.join(',')}`,
					message: label,
					onUndo: () => {
						void fetch('/resources/undo-delete', {
							method: 'POST',
							headers: { 'Content-Type': 'application/json' },
							credentials: 'same-origin',
							body: JSON.stringify({
								intent: 'delete-shopping',
								itemIds: addedItemIds,
								originClientId: getHouseholdClientId(),
							}),
						})
							.then((response) => {
								if (!response.ok) throw new Error(`HTTP ${response.status}`)
								loaderCache.clear()
								void revalidator.revalidate()
							})
							.catch(() => {
								toast.error('Couldn’t undo adding those items. Try again.')
							})
					},
				})
			} else {
				toast.success(label)
			}
		}
		if (moveItemIds.length > 0) {
			toast.info(
				`${moveItemIds.length} item${moveItemIds.length === 1 ? ' is' : 's are'} already in Later`,
				{
					action: {
						label: 'Move to Next shop',
						onClick: () => {
							const data = new FormData()
							data.set('originClientId', getHouseholdClientId())
							data.set('intent', 'move-items')
							data.set('itemIds', JSON.stringify(moveItemIds))
							data.set('horizon', NEXT_SHOP)
							void moveItemsFetcher.submit(data, { method: 'POST' })
						},
					},
				},
			)
		}
	})

	const handleSpeechResult = useCallback(
		(items: TranscribedItem[], transcription: string | null) => {
			if (items.length === 0) return
			if (items.length === 1) {
				// Single item: populate the input for review
				const item = items[0]!
				setName(item.name)
				if (item.quantity || item.unit) {
					setQuantity(item.quantity)
					setUnit(item.unit)
					onShowQuantity?.()
				}
				if (transcription) {
					toast.info(`Heard: "${transcription}"`)
				}
				inputRef.current?.focus()
			} else {
				// Multiple items: bulk-add directly
				const fd = new FormData()
				fd.set('originClientId', getHouseholdClientId())
				fd.set('intent', 'bulk-add')
				fd.set('items', JSON.stringify(items))
				fd.set('horizon', NEXT_SHOP)
				void bulkAddFetcher.submit(fd, { method: 'POST' })
				onVoiceItemsAdded?.(items.map((i) => i.name))
				const heard =
					transcription &&
					(transcription.length > 60
						? transcription.slice(0, 60) + '…'
						: transcription)
				if (heard) toast.info(`Heard: "${heard}"`)
			}
		},
		[bulkAddFetcher, onShowQuantity, onVoiceItemsAdded],
	)

	const handleSpeechError = useCallback((msg: string) => toast.error(msg), [])
	const speech = useSpeechToText({
		onResult: handleSpeechResult,
		onError: handleSpeechError,
	})

	return {
		addFetcher,
		bulkAddFetcher,
		moveItemsFetcher,
		name,
		setName,
		quantity,
		setQuantity,
		unit,
		setUnit,
		warningDismissed,
		setWarningDismissed,
		inputRef,
		resetForm,
		...speech,
	}
}
