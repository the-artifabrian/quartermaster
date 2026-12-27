import { useCallback, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useRevalidator } from 'react-router'
import { useIsOnline } from '#app/components/offline-indicator.tsx'
import { WarningBanner } from '#app/components/shopping-warning-banner.tsx'
import { BottomSheet } from '#app/components/ui/bottom-sheet.tsx'
import { Icon } from '#app/components/ui/icon.tsx'
import { useShoppingQuickAdd } from '#app/hooks/use-shopping-quick-add.ts'
import {
	getHouseholdClientId,
	HouseholdClientInput,
} from '#app/utils/household-client.tsx'
import { loaderCache } from '#app/utils/loader-cache.ts'
import { cn } from '#app/utils/misc.tsx'
import { parseTypedItem } from '#app/utils/parse-speech-item.ts'
import { NEXT_SHOP } from '#app/utils/shopping-horizon.ts'
import { shoppingOutboxManager } from '#app/utils/shopping-outbox-manager.ts'

/** A row this sheet added since it opened, as the server saved or queued it. */
type AddedRow = {
	id: string
	name: string
	quantity: string | null
	unit: string | null
	checkVersion: number
	queuedKey?: string
}

type AddedLine = AddedRow & {
	/** Its Undo: not tapped, waiting on the server, or refused and why. */
	undo: 'ready' | 'sending' | 'failed' | 'changed' | 'sent'
}

function addedRow(data: unknown): AddedRow | null {
	if (!data || typeof data !== 'object' || !('item' in data)) return null
	const record = data as { item?: Partial<AddedRow>; queuedKey?: unknown }
	const item = record.item
	return item &&
		typeof item.id === 'string' &&
		typeof item.name === 'string' &&
		typeof item.checkVersion === 'number'
		? {
				id: item.id,
				name: item.name,
				quantity: item.quantity ?? null,
				unit: item.unit ?? null,
				checkVersion: item.checkVersion,
				...(typeof record.queuedKey === 'string'
					? { queuedKey: record.queuedKey }
					: {}),
			}
		: null
}

/**
 * Takes back a row the sheet added, if it is still the row as added
 * (resources/undo-delete): `changed` when someone checked, edited or added to
 * it since, and it stays.
 */
async function takeBack(row: AddedRow) {
	const response = await fetch('/resources/undo-delete', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		credentials: 'same-origin',
		body: JSON.stringify({
			intent: 'take-back-add',
			itemId: row.id,
			added: {
				checkVersion: row.checkVersion,
				name: row.name,
				quantity: row.quantity,
				unit: row.unit,
			},
			originClientId: getHouseholdClientId(),
		}),
	})
	if (!response.ok) throw new Error(`Undo route answered ${response.status}`)
	const { status } = (await response.json()) as { status: string }
	if (status === 'deleted' || status === 'gone' || status === 'changed')
		return status
	throw new Error(`Unexpected answer: ${status}`)
}

/**
 * Adding on a phone: an "Add an item" pill floating at the bottom right,
 * above the tab bar, opens a compact Add to Shopping sheet anchored above the
 * keyboard. It stays open between adds, keeping the composer in the thumb
 * zone footer and scrolling what it added above it, each with an Undo.
 */
export function ShoppingAddBar({
	listId,
	open,
	onOpenChange,
	onVoiceItemsAdded,
}: {
	listId?: string
	open: boolean
	onOpenChange: (open: boolean) => void
	onVoiceItemsAdded?: (names: string[]) => void
}) {
	const [showQty, setShowQty] = useState(false)
	const [added, setAdded] = useState<AddedLine[]>([])
	const qtyInputRef = useRef<HTMLInputElement>(null)
	const addedListRef = useRef<HTMLUListElement>(null)
	const revalidator = useRevalidator()
	const isOnline = useIsOnline()

	const handleItemAdded = useCallback((data: Record<string, unknown>) => {
		const row = addedRow(data)
		if (row)
			setAdded((lines) => [
				{ ...row, undo: 'ready' },
				...lines.filter((other) => other.id !== row.id),
			])
	}, [])
	const handleShowQuantity = useCallback(() => setShowQty(true), [])
	const handleVoiceItemsAdded = useCallback(
		(names: string[]) => {
			onVoiceItemsAdded?.(names)
			onOpenChange(false)
		},
		[onVoiceItemsAdded, onOpenChange],
	)
	const {
		addFetcher: fetcher,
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
		isRecording,
		isTranscribing,
		startRecording,
		stopRecording,
	} = useShoppingQuickAdd({
		onItemAdded: handleItemAdded,
		onShowQuantity: handleShowQuantity,
		onVoiceItemsAdded: handleVoiceItemsAdded,
	})

	// What was typed clears when the sheet opens again, and so do the last
	// add's warning and the list of what it added. Not on close: the sheet
	// leaves showing what it showed.
	const [wasOpen, setWasOpen] = useState(open)
	const [dataBeforeOpen, setDataBeforeOpen] = useState(fetcher.data)
	if (open !== wasOpen) {
		setWasOpen(open)
		if (open) {
			resetForm()
			setShowQty(false)
			setAdded([])
			setDataBeforeOpen(fetcher.data)
		}
	}

	/**
	 * Opens the sheet and focuses its field inside the tap: iOS raises the
	 * keyboard only for a focus the tap itself makes, not one a moment later.
	 */
	function openSheet() {
		flushSync(() => onOpenChange(true))
		// The sheet is still sliding up: focusing must not scroll the page.
		inputRef.current?.focus({ preventScroll: true })
	}

	useEffect(() => {
		if (showQty) {
			qtyInputRef.current?.focus()
		}
	}, [showQty])

	// When a queued offline add finishes flushing while this sheet stays open,
	// swap its queuedKey for the saved server row so Undo works seamlessly.
	useEffect(() => {
		return shoppingOutboxManager.onAddFlushed(({ key, item }) => {
			if (!item) return
			setAdded((lines) =>
				lines.map((line) =>
					line.queuedKey === key
						? {
								id: item.id,
								name: item.name,
								quantity: item.quantity,
								unit: item.unit,
								checkVersion: item.checkVersion,
								undo: 'ready',
							}
						: line,
				),
			)
		})
	}, [])

	const setUndo = (id: string, undo: AddedLine['undo']) =>
		setAdded((lines) =>
			lines.map((line) => (line.id === id ? { ...line, undo } : line)),
		)

	/**
	 * The line stays until the server answers: it goes once the row is
	 * deleted, says so if the row changed and stays, and offers Undo again if
	 * the request failed.
	 */
	async function undoAdd(line: AddedLine) {
		inputRef.current?.focus({ preventScroll: true })
		if (line.queuedKey) {
			const removed = await shoppingOutboxManager.takeBackQueuedAdd(
				line.queuedKey,
			)
			if (removed) {
				setAdded((lines) => lines.filter((other) => other.id !== line.id))
			} else {
				setUndo(line.id, 'sent')
			}
			return
		}
		setUndo(line.id, 'sending')
		let answer: Awaited<ReturnType<typeof takeBack>>
		try {
			answer = await takeBack(line)
		} catch {
			setUndo(line.id, 'failed')
			return
		}
		if (answer === 'changed') {
			setUndo(line.id, 'changed')
			return
		}
		// A Shopping-only write outside the Router: clear memory and reload the
		// list without evicting unrelated offline `.data` fallbacks.
		loaderCache.clear()
		void revalidator.revalidate()
		setAdded((lines) => lines.filter((other) => other.id !== line.id))
	}
	const warningData =
		fetcher.data &&
		fetcher.data !== dataBeforeOpen &&
		typeof fetcher.data === 'object' &&
		'warningType' in fetcher.data &&
		fetcher.data.status === 'warning'
			? fetcher.data
			: null
	const showWarning = !warningDismissed && warningData != null
	const canForce = showWarning && warningData.warningType !== 'move_to_section'

	const topAddedId = added[0]?.id
	useEffect(() => {
		if (!topAddedId) return
		const scroller = addedListRef.current?.closest('[data-bottom-sheet-body]')
		if (scroller) scroller.scrollTop = 0
	}, [topAddedId])

	const hasBody = added.length > 0

	// print:hidden guards browser-initiated Cmd+P. Print pages are narrower
	// than the md breakpoint, so the pill would repeat on every page.
	return (
		<div className="md:hidden print:hidden">
			{/* Stays mounted under the sheet so focus can come back to it, and
			    comes before it so the leaving sheet slides over it. The strip
			    lets taps through to the list; only the pill takes them. Undo
			    toasts sit above it (tailwind.css, "Undo toasts"). */}
			<div
				data-shopping-add-bar=""
				className="pointer-events-none fixed inset-x-0 bottom-[calc(var(--bottom-nav-h)+var(--bottom-nav-inset)+1px)] z-40 flex justify-end px-4 py-3"
			>
				<button
					type="button"
					aria-haspopup="dialog"
					onClick={openSheet}
					// In dark the card is close to the page, so the edge is lighter.
					className="bg-card text-foreground border-border shadow-warm-md pointer-events-auto flex h-12 items-center gap-2 rounded-full border pr-5 pl-4 text-base font-medium transition-[scale] duration-150 ease-(--ease-micro) select-none active:scale-[0.97] dark:border-white/20"
				>
					<Icon name="plus" size="sm" className="text-primary" />
					Add an item
				</button>
			</div>
			<BottomSheet
				open={open}
				onClose={() => onOpenChange(false)}
				labelledBy="shopping-add-sheet-title"
				title="Add to Shopping"
				initialFocusRef={inputRef}
				footer={
					<>
						{showWarning && (
							<WarningBanner
								actionData={warningData}
								onDismiss={() => setWarningDismissed(true)}
								onMoved={() => {
									setName('')
									setQuantity('')
									setUnit('')
								}}
								onAddAnyway={() => {
									const fd = new FormData()
									fd.set('originClientId', getHouseholdClientId())
									fd.set('intent', 'add')
									fd.set('horizon', NEXT_SHOP)
									fd.set('force', 'true')
									fd.set('name', name)
									if (quantity) fd.set('quantity', quantity)
									if (unit) fd.set('unit', unit)
									void fetcher.submit(fd, { method: 'POST' })
								}}
							/>
						)}
						<fetcher.Form
							method="POST"
							onSubmit={(e) => {
								const trimmed = name.trim()
								if (!trimmed) {
									e.preventDefault()
									return
								}
								if (
									typeof navigator !== 'undefined' &&
									navigator.onLine === false &&
									shoppingOutboxManager.getScope()
								) {
									e.preventDefault()
									let parsedName = trimmed
									let parsedQty = quantity.trim() || null
									let parsedUnit = unit.trim() || null
									if (!parsedQty) {
										const parsed = parseTypedItem(trimmed)
										if (parsed?.name) {
											parsedName = parsed.name
											parsedQty = parsed.quantity || null
											parsedUnit = parsed.unit || parsedUnit
										}
									}
									resetForm()
									inputRef.current?.focus()
									void shoppingOutboxManager
										.enqueueAdd({
											listId: listId ?? '',
											name: parsedName,
											quantity: parsedQty,
											unit: parsedUnit,
											horizon: NEXT_SHOP,
										})
										.then((entry) => {
											setAdded((lines) => [
												{
													id: `queued:${entry.key}`,
													queuedKey: entry.key,
													name: entry.name,
													quantity: entry.quantity,
													unit: entry.unit,
													checkVersion: 0,
													undo: 'ready',
												},
												...lines.filter(
													(other) => other.queuedKey !== entry.key,
												),
											])
										})
										.catch(() => {})
								}
							}}
						>
							<HouseholdClientInput />
							<input type="hidden" name="intent" value="add" />
							<input type="hidden" name="horizon" value={NEXT_SHOP} />
							{canForce && <input type="hidden" name="force" value="true" />}
							<div className="flex items-center gap-2">
								<input
									ref={inputRef}
									name="name"
									value={name}
									onChange={(e) => {
										setName(e.target.value)
										setWarningDismissed(false)
									}}
									placeholder="Add an item…"
									enterKeyHint="go"
									autoCapitalize="none"
									// 16px, so iOS doesn't zoom the page into the field.
									className="border-border/50 placeholder:text-muted-foreground focus:border-primary/30 focus:ring-primary/20 h-11 min-w-0 flex-1 rounded-lg border bg-transparent px-3 text-base outline-none focus:ring-1"
								/>
								<button
									type="button"
									onClick={isRecording ? stopRecording : startRecording}
									disabled={isTranscribing || (!isOnline && !isRecording)}
									className={cn(
										'flex size-11 shrink-0 items-center justify-center rounded-full transition-colors disabled:opacity-50',
										isRecording
											? 'bg-destructive text-destructive-foreground animate-pulse'
											: 'bg-muted text-muted-foreground',
									)}
									aria-label={
										isRecording
											? 'Stop recording'
											: isTranscribing
												? 'Transcribing…'
												: !isOnline
													? 'Voice input (offline)'
													: 'Voice input'
									}
								>
									{isTranscribing ? (
										<Icon name="update" className="size-4 animate-spin" />
									) : (
										<Icon name="microphone" className="size-5" />
									)}
								</button>
								<button
									type="submit"
									disabled={!name.trim() || fetcher.state !== 'idle'}
									className="bg-primary-fill text-primary-foreground flex size-11 shrink-0 items-center justify-center rounded-full disabled:opacity-50"
									aria-label="Add to Next shop"
								>
									<Icon name="plus" className="size-5" />
								</button>
							</div>
							{showQty ? (
								<div className="mt-2 flex items-center gap-2">
									<input
										ref={qtyInputRef}
										name="quantity"
										value={quantity}
										onChange={(e) => setQuantity(e.target.value)}
										placeholder="Qty"
										enterKeyHint="go"
										className="border-border/50 placeholder:text-muted-foreground focus:border-primary/30 h-11 w-20 rounded-lg border bg-transparent px-2 text-base outline-none"
									/>
									<input
										name="unit"
										value={unit}
										onChange={(e) => setUnit(e.target.value)}
										placeholder="Unit"
										enterKeyHint="go"
										autoCapitalize="none"
										autoCorrect="off"
										className="border-border/50 placeholder:text-muted-foreground focus:border-primary/30 h-11 min-w-0 flex-1 rounded-lg border bg-transparent px-2 text-base outline-none"
									/>
									<button
										type="button"
										onPointerDown={(e) => e.preventDefault()}
										onClick={() => {
											setShowQty(false)
											inputRef.current?.focus()
										}}
										className="text-muted-foreground hover:text-foreground -mr-2 flex min-h-11 min-w-11 shrink-0 items-center justify-center px-2 text-sm"
									>
										Hide
									</button>
								</div>
							) : (
								<button
									type="button"
									onPointerDown={(e) => e.preventDefault()}
									onClick={() => setShowQty(true)}
									className="text-muted-foreground hover:text-foreground -mx-1 -mb-1 flex min-h-11 items-center px-1 text-sm"
								>
									+ Qty &amp; unit
								</button>
							)}
						</fetcher.Form>
					</>
				}
			>
				{hasBody ? (
					<ul
						ref={addedListRef}
						aria-label="Just added"
						className="divide-border/40 divide-y"
					>
						{added.map((line) => (
							<li key={line.id} className="flex min-h-12 items-center gap-3">
								<div className="min-w-0 flex-1 py-2">
									<p className="break-words">
										<span className="text-item-name font-medium">
											{line.name}
										</span>
										{(line.quantity || line.unit) && (
											<span className="text-muted-foreground ml-2 text-sm">
												{[line.quantity, line.unit].filter(Boolean).join(' ')}
											</span>
										)}
									</p>
									{(line.undo === 'changed' ||
										line.undo === 'failed' ||
										line.undo === 'sent') && (
										<p role="status" className="text-muted-foreground text-sm">
											{line.undo === 'changed'
												? 'It changed since you added it, so it stays.'
												: line.undo === 'sent'
													? 'Already sent to Shopping — remove it from the list.'
													: 'Couldn’t take it back. Try again.'}
										</p>
									)}
								</div>
								{line.undo !== 'changed' && line.undo !== 'sent' && (
									<button
										type="button"
										onClick={() => void undoAdd(line)}
										disabled={line.undo === 'sending'}
										aria-label={`Undo adding ${line.name}`}
										className="text-primary -mr-3 flex min-h-11 shrink-0 items-center px-3 text-sm font-semibold disabled:opacity-50"
									>
										Undo
									</button>
								)}
							</li>
						))}
					</ul>
				) : null}
			</BottomSheet>
		</div>
	)
}
