import { useEffect, useRef, useState } from 'react'
import { useFetcher, useRevalidator } from 'react-router'
import { toast } from 'sonner'
import { useSpinDelay } from 'spin-delay'
import { useIsOnline } from '#app/components/offline-indicator.tsx'
import { BottomSheet, opensAsSheet } from '#app/components/ui/bottom-sheet.tsx'
import { Button } from '#app/components/ui/button.tsx'
import { CheckCircle } from '#app/components/ui/check-circle.tsx'
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from '#app/components/ui/dropdown-menu.tsx'
import { Icon } from '#app/components/ui/icon.tsx'
import { Input } from '#app/components/ui/input.tsx'
import { StatusButton } from '#app/components/ui/status-button.tsx'
import { type ShoppingListItem } from '#app/generated/prisma/client.ts'
import { parseAmount } from '#app/utils/fractions.ts'
import { cn } from '#app/utils/misc.tsx'
import {
	getProduceCountDisplay,
	isWeightUnit,
} from '#app/utils/produce-weights.ts'
import { loadedToday } from '#app/utils/date.ts'
import { LATER, NEXT_SHOP } from '#app/utils/shopping-horizon.ts'
import {
	formatShoppingMealAmounts,
	formatShoppingMealSource,
	type ShoppingMealSource,
} from '#app/utils/shopping-provenance.ts'
import { keepsOwnAmount } from '#app/utils/shopping-row-source.ts'
import { rowChangedMessage } from '#app/utils/meal-shopping-messages.ts'
import { type ShoppingItemDisplay } from '#app/utils/shopping-optimistic.ts'
import { useFetcherSettled } from '#app/hooks/use-fetcher-settled.ts'
import { useSwipeRow } from '#app/hooks/use-swipe-row.ts'
import { type useShoppingChecks } from '#app/hooks/use-shopping-checks.tsx'
import { useDeleteWithUndo } from '#app/components/undo-delete.tsx'
import { shoppingOutboxManager } from '#app/utils/shopping-outbox-manager.ts'
import {
	getHouseholdClientId,
	HouseholdClientInput,
} from '#app/utils/household-client.tsx'

/** Each action revealed behind a swiped row is this wide (px). */
const SWIPE_ACTION_WIDTH = 76
/**
 * How far up from the bottom of the screen a row's menu keeps clear (px): the
 * tab bar and the floating add pill sit there, so a menu for a row near them
 * opens upward instead of under them.
 */
function bottomClearance() {
	const tops = [
		'[data-bottom-nav]',
		'[data-shopping-add-bar]',
		'[data-floating-timers]',
	]
		.map((selector) =>
			document.querySelector(selector)?.getBoundingClientRect(),
		)
		.filter((box) => box && box.height > 0)
		.map((box) => box!.top)
	return tops.length ? window.innerHeight - Math.min(...tops) + 8 : 8
}

/** What the Shopping action answers to a row Edit or Remove generated amount. */
type RowWriteData =
	| { status: 'success' }
	| { status: 'error'; submission?: { error?: unknown } }
	| { status: 'invalid'; message: string }
	| {
			status: 'conflict'
			item: {
				checkVersion: number
				checked: boolean
				display: ShoppingItemDisplay
				mealShare: { quantity: string | null; unit: string | null } | null
			}
	  }

type ShoppingListItemCardProps = {
	checks: ReturnType<typeof useShoppingChecks>
	item: ShoppingListItem & {
		display?: ShoppingItemDisplay
		mealSources?: ShoppingMealSource[]
		queuedKey?: string
	}
	isVoiceAdded?: boolean
	/** Briefly highlighted when added by another Household member live. */
	isLiveAdded?: boolean
	/**
	 * Its check moved it and it hasn't reached its new place yet: its menu
	 * and swipe wait, so nothing opens on a row about to fold away.
	 */
	moving?: boolean
	/**
	 * Its check had focus when tapped. Once it has moved, its check takes focus
	 * back, if the move dropped it and nothing else has taken it.
	 */
	followFocus?: boolean
	onFocusFollowed?: () => void
}

export function ShoppingListItemCard({
	checks,
	item,
	isVoiceAdded,
	isLiveAdded = false,
	moving = false,
	followFocus = false,
	onFocusFollowed,
}: ShoppingListItemCardProps) {
	const checkButtonRef = useRef<HTMLButtonElement>(null)
	useEffect(() => {
		if (!followFocus || moving) return
		const active = document.activeElement
		if (!active || active === document.body)
			// Where it landed may be off screen: focus must not scroll there.
			checkButtonRef.current?.focus({ preventScroll: true })
		onFocusFollowed?.()
	}, [followFocus, moving, onFocusFollowed])
	const [isEditing, setIsEditing] = useState(false)
	// On a phone the editor is a bottom sheet over the row; wider, it takes
	// the row's place. Set when it opens.
	const [editInSheet, setEditInSheet] = useState(false)
	// Each open starts a fresh form, even one that reopens a sheet still
	// leaving with what was typed before.
	const [editCount, setEditCount] = useState(0)
	const menuTriggerRef = useRef<HTMLButtonElement>(null)
	const [menuOpen, setMenuOpen] = useState(false)
	// Edit replaces the row, trigger included, so the closing menu has no
	// trigger to hand focus back to; the edit field takes it instead.
	const openingEdit = useRef(false)
	const editFetcher = useFetcher<RowWriteData>()
	// The row version Edit opened at, so a save made after someone else
	// changed the row is refused instead of overwriting what they did. After
	// a refusal it is the version the server sent back with the new amount.
	const [editVersion, setEditVersion] = useState(item.checkVersion)
	const [editNotice, setEditNotice] = useState<string | null>(null)
	const revalidator = useRevalidator()
	const checkState = checks.state(item.id)
	const isChecking = checkState === 'saving' || checkState === 'reconciling'
	const showCheckSpinner = useSpinDelay(isChecking, {
		delay: 400,
		minDuration: 0,
	})
	const deleteWithUndo = useDeleteWithUndo()
	const moveFetcher = useFetcher()
	const removeGeneratedFetcher = useFetcher<RowWriteData>()
	const isOnline = useIsOnline()
	const menuPointer = useRef<string | null>(null)

	// Close edit mode when a save settles. One the server refused stays open
	// with what was typed and says why.
	useFetcherSettled(editFetcher, (data) => {
		if (data?.status === 'conflict') {
			// A refused save does not reload the list by itself.
			void revalidator.revalidate()
			if (data.item.checked) {
				// Checked rows have no Edit, so what was bought stays.
				setIsEditing(false)
				toast.warning(
					`${item.name} was checked off, so your edit wasn’t saved.`,
				)
			} else {
				setEditVersion(data.item.checkVersion)
				setEditNotice(rowChangedMessage(data.item))
			}
		} else if (isEditing && data?.status !== 'error') {
			setIsEditing(false)
		}
	})

	// When Remove generated amount is refused because the row changed, show
	// the row as it is now and say so.
	useFetcherSettled(removeGeneratedFetcher, (data) => {
		if (data?.status === 'conflict') {
			void revalidator.revalidate()
			toast.warning(`${item.name} changed. Check its amount, then try again.`)
		} else if (data?.status === 'invalid') {
			toast.warning(data.message)
		}
	})

	const optimisticChecked = item.checked

	// The displayed quantity groups the row with its current Meal
	// contributions, computed by the loader. The row's stored
	// quantity/unit stay the editable manual identity below.
	const display = item.display ?? {
		quantity: item.quantity,
		unit: item.unit,
		combined: false,
	}
	const mealSources = item.mealSources ?? []
	const isOptimistic =
		item.id.startsWith('optimistic:') || item.id.startsWith('queued:')
	const queuedKey =
		item.queuedKey ??
		(item.id.startsWith('queued:')
			? item.id.slice('queued:'.length)
			: undefined)
	const isQueuedAdd = Boolean(queuedKey)
	const isQueuedCheck = checkState === 'queued'
	const provenanceCue =
		mealSources.length > 1
			? `${mealSources.length} Meals`
			: mealSources.length === 1 || display.combined
				? 'From Plan'
				: null
	// Read only inside client-opened overlays so SSR and hydration never drift.
	const overlayToday = menuOpen || isEditing ? loadedToday(undefined) : ''

	// Swiping a row left reveals Later (or Next shop) and Delete: the menu's
	// two most common actions, one gesture away (including on checked items).
	// Online-only mutations stay disabled while offline or while this row's
	// check is still queued so they never fail silently or race with sync.
	const blocksActions = Boolean(checkState) && checkState !== 'queued'
	const onlineMutationsBlocked = !isOnline || isQueuedCheck
	const swipeWidth = SWIPE_ACTION_WIDTH * 2
	const swipe = useSwipeRow<HTMLDivElement>({
		enabled:
			!isEditing &&
			!isOptimistic &&
			!blocksActions &&
			!onlineMutationsBlocked &&
			!moving,
		width: swipeWidth,
		onSwiped: (open) => {
			if (open) setMenuOpen(false)
		},
	})
	const swipeOpen = swipe.open

	const serverError =
		isEditing &&
		editFetcher.data?.status === 'error' &&
		editFetcher.data?.submission?.error
			? 'Check the name and amount, then try again.'
			: isEditing
				? editNotice
				: null
	const serverErrorId = `edit-${item.id}-notice`
	const moveTarget = item.horizon === LATER ? NEXT_SHOP : LATER
	const moveLabel = moveTarget === LATER ? 'Move to Later' : 'Move to Next shop'
	// Goes at once with an Undo toast; the delete is sent when the toast goes.
	const deleteItem = () =>
		deleteWithUndo({
			key: `shopping-item:${item.id}`,
			hides: [item.id],
			message: `Deleted ${item.name}`,
			what: item.name,
			request: { intent: 'delete-shopping', itemIds: [item.id] },
		})
	const submitRowIntent = (
		fetcher: ReturnType<typeof useFetcher>,
		fields: Record<string, string>,
	) =>
		void fetcher.submit(
			{ ...fields, itemId: item.id, originClientId: getHouseholdClientId() },
			{ method: 'POST' },
		)

	const editor = (
		<editFetcher.Form
			key={editCount}
			method="POST"
			onKeyDown={(e) => {
				if (e.key === 'Escape') setIsEditing(false)
			}}
		>
			<HouseholdClientInput />
			<input type="hidden" name="intent" value="edit" />
			<input type="hidden" name="itemId" value={item.id} />
			<input type="hidden" name="observedVersion" value={editVersion} />
			<div className={editInSheet ? 'space-y-3' : 'space-y-2'}>
				<EditField label="Name" id={`edit-${item.id}-name`} show={editInSheet}>
					<Input
						id={`edit-${item.id}-name`}
						name="name"
						defaultValue={item.name}
						placeholder="Item name"
						// Items stay lowercase, like the ones From Plan.
						autoCapitalize="none"
						autoFocus
						required
						maxLength={200}
					/>
				</EditField>
				<div className="flex gap-2">
					<EditField
						label="Quantity"
						id={`edit-${item.id}-quantity`}
						show={editInSheet}
						className="flex-1"
					>
						<Input
							id={`edit-${item.id}-quantity`}
							name="quantity"
							aria-describedby={serverError ? serverErrorId : undefined}
							defaultValue={
								keepsOwnAmount(item.source)
									? (item.quantity ?? '')
									: (display.quantity ?? '')
							}
							placeholder="Qty"
							enterKeyHint="done"
							className="flex-1"
							maxLength={50}
						/>
					</EditField>
					<EditField
						label="Unit"
						id={`edit-${item.id}-unit`}
						show={editInSheet}
						className="flex-1"
					>
						<Input
							id={`edit-${item.id}-unit`}
							name="unit"
							defaultValue={
								keepsOwnAmount(item.source)
									? (item.unit ?? '')
									: (display.unit ?? '')
							}
							placeholder="Unit"
							autoCapitalize="none"
							autoCorrect="off"
							className="flex-1"
							maxLength={20}
						/>
					</EditField>
				</div>
				<p
					id={serverErrorId}
					role="alert"
					className="text-foreground-destructive text-sm empty:hidden"
				>
					{serverError}
				</p>
				{mealSources.length > 0 ? (
					<ShoppingProvenanceList
						sources={mealSources}
						today={overlayToday}
						className="bg-muted/40 rounded-md px-2.5 py-2"
					/>
				) : null}
				{editInSheet ? (
					// A sheet closes by its own Close; Save is full width.
					<StatusButton
						type="submit"
						className="mt-1 w-full"
						status={editFetcher.state !== 'idle' ? 'pending' : 'idle'}
						disabled={editFetcher.state !== 'idle'}
					>
						Save
					</StatusButton>
				) : (
					<div className="flex justify-end gap-2">
						<Button
							type="button"
							variant="ghost"
							size="sm"
							onClick={() => setIsEditing(false)}
						>
							Cancel
						</Button>
						<StatusButton
							type="submit"
							size="sm"
							status={editFetcher.state !== 'idle' ? 'pending' : 'idle'}
							disabled={editFetcher.state !== 'idle'}
						>
							Save
						</StatusButton>
					</div>
				)}
			</div>
		</editFetcher.Form>
	)

	if (isEditing && !editInSheet) {
		return (
			<div
				className="p-3"
				role="group"
				aria-label={`${item.name} Shopping item`}
			>
				{editor}
			</div>
		)
	}

	return (
		<div
			// Reaches 14px into the right gutter, so the dots glyph of the 44px
			// menu button ends on the content edge, under the list's hairlines.
			className="group relative -mr-3.5 overflow-hidden"
			role="group"
			aria-label={`${item.name} Shopping item`}
			// A row added just now eases in (tailwind.css); the saved row that
			// replaces it does not.
			data-optimistic-row={item.id.startsWith('optimistic:') ? '' : undefined}
		>
			{/* Behind the row, uncovered by a swipe to the left. Out of reach of
			    taps, Tab and VoiceOver until then; the menu holds the same
			    actions. */}
			<div
				className="absolute inset-y-0 right-0 flex"
				style={{ width: swipeWidth }}
				aria-hidden={!swipeOpen}
				inert={!swipeOpen}
			>
				<button
					type="button"
					onClick={() => {
						swipe.close()
						submitRowIntent(moveFetcher, {
							intent: 'move',
							horizon: moveTarget,
						})
					}}
					className="bg-secondary text-secondary-foreground active:bg-secondary/80 flex flex-1 flex-col items-center justify-center gap-1 text-xs font-medium"
				>
					<Icon
						name={moveTarget === LATER ? 'arrow-down' : 'arrow-up'}
						size="sm"
					/>
					{moveTarget === LATER ? 'Later' : 'Next shop'}
				</button>
				<button
					type="button"
					onClick={() => {
						deleteItem()
						swipe.closeAfterDelete()
					}}
					className="bg-destructive text-destructive-foreground active:bg-destructive/90 flex flex-1 flex-col items-center justify-center gap-1 text-xs font-medium"
				>
					<Icon name="trash" size="sm" />
					Delete
				</button>
			</div>
			<div
				ref={swipe.ref}
				// A tap on an open row shuts it instead of checking the item.
				{...swipe.handlers}
				className={cn(
					'relative flex touch-pan-y touch-pinch-zoom flex-wrap items-center gap-3',
					(isVoiceAdded || isLiveAdded) && !optimisticChecked
						? 'bg-primary-tint'
						: 'bg-background',
				)}
			>
				{/* Whole row toggles checkbox */}
				<div className="flex min-w-0 flex-1 items-center gap-3">
					<button
						ref={checkButtonRef}
						type="button"
						onClick={() => checks.toggle({ ...item, display })}
						disabled={isOptimistic}
						aria-pressed={optimisticChecked}
						aria-busy={isChecking || undefined}
						aria-describedby={
							checkState ? `check-status-${item.id}` : undefined
						}
						// The padding sits on the button, not the row, so a tap anywhere
						// in the row's height checks it off.
						className="group/check flex min-h-14 min-w-0 flex-1 cursor-pointer items-center gap-3 py-2.5 text-left select-none"
						aria-label={`${optimisticChecked ? 'Uncheck' : 'Check off'} ${item.name}`}
					>
						<CheckCircle
							checked={optimisticChecked}
							className="group-enabled/check:group-active/check:scale-[0.97]"
						/>

						{/* The amount follows the name on its line when it fits; on a
						    wide printed page it is the line under it. */}
						<div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 print:md:block">
							<span
								className={cn(
									'text-item-name inline font-medium break-words print:md:block',
									optimisticChecked &&
										'text-faint decoration-faint line-through decoration-2',
								)}
							>
								{item.name}
								{isVoiceAdded && !optimisticChecked && (
									<>
										<Icon
											name="microphone"
											aria-hidden
											className="text-muted-foreground ml-1.5 inline size-3.5 align-middle"
										/>
										<span className="sr-only"> (added by voice)</span>
									</>
								)}
							</span>
							{(display.quantity || display.unit) && (
								<span
									className={cn(
										'inline text-sm print:md:block',
										optimisticChecked ? 'text-faint' : 'text-muted-foreground',
									)}
								>
									<ProduceCountLine
										name={item.name}
										quantity={display.quantity}
										unit={display.unit}
									/>
								</span>
							)}
							{provenanceCue && (
								<span
									className={cn(
										'inline text-xs print:md:hidden',
										optimisticChecked ? 'text-faint' : 'text-muted-foreground',
									)}
								>
									{provenanceCue}
								</span>
							)}
							{(isQueuedAdd || isQueuedCheck) && (
								<span
									className={cn(
										'inline text-xs print:hidden',
										optimisticChecked ? 'text-faint' : 'text-muted-foreground',
									)}
								>
									Waiting to sync
								</span>
							)}
						</div>
					</button>
				</div>

				<DropdownMenu modal={false} open={menuOpen} onOpenChange={setMenuOpen}>
					<DropdownMenuTrigger
						asChild
						disabled={blocksActions || moving || (isOptimistic && !isQueuedAdd)}
					>
						<button
							ref={menuTriggerRef}
							type="button"
							// Radix opens a menu on pointerdown. A finger opens it on the
							// tap instead, so a row swipe that starts here (where a thumb
							// starts a left swipe) swallows that tap and leaves it shut.
							onPointerDown={(event) => {
								menuPointer.current = event.pointerType
								if (event.pointerType !== 'mouse') event.preventDefault()
							}}
							onClick={() => {
								if (menuPointer.current && menuPointer.current !== 'mouse') {
									setMenuOpen((open) => !open)
								}
								menuPointer.current = null
							}}
							className="text-muted-foreground/70 hover:bg-muted hover:text-foreground active:bg-muted flex size-11 shrink-0 items-center justify-center rounded-full transition-colors disabled:opacity-40"
							aria-label="Item actions"
						>
							<Icon
								name={
									isChecking && showCheckSpinner ? 'update' : 'dots-horizontal'
								}
								className={cn(
									'size-4',
									isChecking && showCheckSpinner && 'motion-safe:animate-spin',
								)}
								aria-hidden
							/>
						</button>
					</DropdownMenuTrigger>
					<DropdownMenuContent
						align="end"
						collisionPadding={
							menuOpen ? { top: 8, bottom: bottomClearance() } : undefined
						}
						className="min-w-48"
						onCloseAutoFocus={(event) => {
							if (!openingEdit.current) return
							openingEdit.current = false
							event.preventDefault()
						}}
					>
						{isQueuedAdd && queuedKey ? (
							<DropdownMenuItem
								variant="destructive"
								onSelect={() => {
									void shoppingOutboxManager
										.takeBackQueuedAdd(queuedKey)
										.then((removed) => {
											if (!removed) {
												toast.info(
													'Already sent to Shopping. Remove it from the list.',
												)
											}
										})
								}}
							>
								<Icon name="trash" size="sm" />
								Remove
							</DropdownMenuItem>
						) : (
							<>
								{onlineMutationsBlocked && (
									<>
										<p
											role="status"
											className="text-muted-foreground px-2 py-1.5 text-xs"
										>
											{!isOnline
												? 'Offline · reconnect to edit, move, or delete'
												: 'Waiting to sync · try again once synced'}
										</p>
										<DropdownMenuSeparator />
									</>
								)}
								<DropdownMenuItem
									disabled={
										onlineMutationsBlocked || moveFetcher.state !== 'idle'
									}
									onSelect={() =>
										submitRowIntent(moveFetcher, {
											intent: 'move',
											horizon: moveTarget,
										})
									}
								>
									<Icon
										name={moveTarget === LATER ? 'arrow-down' : 'arrow-up'}
										size="sm"
									/>
									{moveLabel}
								</DropdownMenuItem>
								{!optimisticChecked && (
									<>
										<DropdownMenuItem
											disabled={onlineMutationsBlocked}
											onSelect={() => {
												openingEdit.current = true
												setEditInSheet(opensAsSheet())
												setEditVersion(item.checkVersion)
												setEditNotice(null)
												setEditCount((count) => count + 1)
												setIsEditing(true)
											}}
										>
											<Icon name="pencil-1" size="sm" />
											Edit
										</DropdownMenuItem>
										{keepsOwnAmount(item.source) && display.combined && (
											<DropdownMenuItem
												disabled={onlineMutationsBlocked}
												onSelect={() =>
													submitRowIntent(removeGeneratedFetcher, {
														intent: 'removeGeneratedAmount',
														observedVersion: String(item.checkVersion),
													})
												}
											>
												<Icon name="reset" size="sm" />
												Remove what the Plan added
											</DropdownMenuItem>
										)}
									</>
								)}
								{mealSources.length > 0 ? (
									<>
										<DropdownMenuSeparator />
										<ShoppingProvenanceList
											sources={mealSources}
											today={overlayToday}
											className="px-2 py-1.5"
										/>
									</>
								) : null}
								<DropdownMenuSeparator />
								<DropdownMenuItem
									variant="destructive"
									disabled={onlineMutationsBlocked}
									onSelect={deleteItem}
								>
									<Icon name="trash" size="sm" />
									Delete
								</DropdownMenuItem>
							</>
						)}
					</DropdownMenuContent>
				</DropdownMenu>
				{checkState && (
					<div
						id={`check-status-${item.id}`}
						className={
							checkState === 'failed'
								? 'text-muted-foreground w-full pb-2.5 pl-9 text-sm'
								: 'sr-only'
						}
						role={checkState === 'failed' ? 'alert' : 'status'}
					>
						{checkState === 'failed'
							? 'Couldn’t confirm this check. Your change is still here.'
							: checkState === 'queued'
								? 'Saved offline. Will sync when online.'
								: checkState === 'reconciling'
									? 'Checking saved state…'
									: 'Saving check…'}
						{checkState === 'failed' && (
							<button
								type="button"
								className="ml-2 min-h-11 underline"
								onClick={() => checks.retry(item.id)}
							>
								Retry
							</button>
						)}
					</div>
				)}
			</div>
			{/* Outside the swiping row, so its taps and drags stay the sheet's. */}
			{editInSheet && (
				<BottomSheet
					open={isEditing}
					onClose={() => setIsEditing(false)}
					labelledBy={`edit-${item.id}-title`}
					title="Edit item"
					returnFocusRef={menuTriggerRef}
				>
					{editor}
				</BottomSheet>
			)}
		</div>
	)
}

/** A visible label over a field in the sheet; the inline editor has none. */
function EditField({
	label,
	id,
	show,
	className,
	children,
}: {
	label: string
	id: string
	show: boolean
	className?: string
	children: React.ReactNode
}) {
	if (!show) return children
	return (
		<div className={className}>
			<label
				htmlFor={id}
				className="text-muted-foreground mb-1 block text-xs font-medium"
			>
				{label}
			</label>
			{children}
		</div>
	)
}

function ShoppingProvenanceList({
	sources,
	today,
	className,
}: {
	sources: ShoppingMealSource[]
	today: string
	className?: string
}) {
	return (
		<div data-testid="shopping-item-provenance" className={className}>
			<p className="text-muted-foreground text-xs font-medium">From Plan</p>
			<ul className="mt-1 space-y-0.5">
				{sources.map((source) => {
					const amount = formatShoppingMealAmounts(source.amounts)
					return (
						<li
							key={source.mealId}
							className="text-muted-foreground flex items-baseline justify-between gap-2 text-xs"
						>
							<span className="min-w-0 truncate">
								{formatShoppingMealSource(source, today)}
							</span>
							{amount ? (
								<span className="shrink-0 tabular-nums">{amount}</span>
							) : null}
						</li>
					)
				})}
			</ul>
		</div>
	)
}

function ProduceCountLine({
	name,
	quantity: rawQuantity,
	unit,
}: {
	name: string
	quantity: string | null
	unit: string | null
}) {
	const quantity = rawQuantity?.replace(/^["']+|["']+$/g, '') || null
	if (quantity && unit && isWeightUnit(unit)) {
		const parsed = parseAmount(quantity)
		if (parsed !== null) {
			const countDisplay = getProduceCountDisplay(name, parsed, unit)
			if (countDisplay) {
				return (
					<>
						{countDisplay} ({quantity} {unit})
					</>
				)
			}
		}
	}
	return (
		<>
			{quantity} {unit}
		</>
	)
}
