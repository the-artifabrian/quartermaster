// The Shopping screen, which routes/shopping.tsx renders.
import { useCallback, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { Link, useRouteLoaderData } from 'react-router'
import { type loader as rootLoader } from '#app/root.tsx'
import { useIsOnline } from '#app/components/offline-indicator.tsx'
import { useHiddenRows } from '#app/components/undo-delete.tsx'
import { ShoppingListLiveRefresh } from '#app/components/shopping-live-refresh.tsx'
import { ShoppingAddBar } from '#app/components/shopping-add-bar.tsx'
import { ShoppingPlanPicker } from '#app/components/shopping-plan-picker.tsx'
import {
	ClearCheckedControl,
	ShoppingItems,
} from '#app/components/shopping-section.tsx'
import {
	ShoppingSwitch,
	ShoppingTitle,
} from '#app/components/shopping-switch.tsx'
import { WarningBanner } from '#app/components/shopping-warning-banner.tsx'
import { Button } from '#app/components/ui/button.tsx'
import { Icon } from '#app/components/ui/icon.tsx'
import { Input } from '#app/components/ui/input.tsx'
import { TabTitle } from '#app/components/ui/title-add-button.tsx'
import { useCheckMoves } from '#app/hooks/use-check-moves.ts'
import {
	type PendingShoppingItem,
	usePendingShoppingItems,
} from '#app/hooks/use-pending-shopping-items.ts'
import { usePinnedHeaderOffset } from '#app/hooks/use-pinned-header-offset.ts'
import { useShoppingChecks } from '#app/hooks/use-shopping-checks.tsx'
import { useShoppingQuickAdd } from '#app/hooks/use-shopping-quick-add.ts'
import {
	getHouseholdClientId,
	HouseholdClientInput,
} from '#app/utils/household-client.tsx'
import { subscribeToHouseholdEvents } from '#app/utils/household-event-source.client.tsx'
import { useOptionalUser } from '#app/utils/user.ts'
import { cn } from '#app/utils/misc.tsx'
import { parseTypedItem } from '#app/utils/parse-speech-item.ts'
import {
	clearableRows,
	placeShoppingRows,
} from '#app/utils/shopping-check-order.ts'
import { LATER, NEXT_SHOP } from '#app/utils/shopping-horizon.ts'
import { mergeOptimisticShoppingItems } from '#app/utils/shopping-optimistic.ts'
import { shoppingOutboxManager } from '#app/utils/shopping-outbox-manager.ts'
import { useStaleRevalidate } from '#app/hooks/use-stale-revalidate.ts'
import { type Route } from '../routes/+types/shopping.ts'

const CHECKED_EXPANDED_KEY = 'qm:shopping:checked-expanded'
const LATER_EXPANDED_KEY = 'qm:shopping:later-expanded'
/** Search shows from this many Shopping items (matching Staples). */
const SEARCH_FROM = 12

export function ShoppingListRoute({ loaderData }: Route.ComponentProps) {
	useStaleRevalidate(loaderData)
	const rootData = useRouteLoaderData<typeof rootLoader>('root')
	const isDemo = rootData?.demoExpiresAt != null
	const currentUserId = useOptionalUser()?.id
	const isOnline = useIsOnline()
	const { shoppingList, hasMealPlan, weeksWithPlans } = loaderData
	const checks = useShoppingChecks(shoppingList.items, shoppingList.id)

	const [search, setSearch] = useState('')
	// On a screen the search field waits behind the magnifier.
	const [searchOpen, setSearchOpen] = useState(false)
	const searchRef = useRef<HTMLInputElement>(null)
	const searchBarRef = useRef<HTMLDivElement>(null)
	const checkedToggleRef = useRef<HTMLButtonElement>(null)
	const magnifierRef = useRef<HTMLButtonElement>(null)
	const titleRowRef = useRef<HTMLDivElement>(null)
	const [laterExpanded, setLaterExpanded] = useState(false)
	const [checkedExpanded, setCheckedExpanded] = useState(true)
	const [quickAddOpen, setQuickAddOpen] = useState(false)
	const [addSheetOpen, setAddSheetOpen] = useState(false)
	const [voiceAddedNames, setVoiceAddedNames] = useState<Set<string>>(new Set())
	const [liveAddedIds, setLiveAddedIds] = useState<Set<string>>(new Set())
	const knownServerIdsRef = useRef<Set<string>>(
		new Set(shoppingList.items.map((item) => item.id)),
	)
	const liveAddEventPendingRef = useRef(false)

	useEffect(() => {
		try {
			const stored = sessionStorage.getItem(CHECKED_EXPANDED_KEY)
			if (stored === 'false') setCheckedExpanded(false)
			const storedLater = sessionStorage.getItem(LATER_EXPANDED_KEY)
			if (storedLater === 'true') setLaterExpanded(true)
		} catch {
			// Ignore blocked sessionStorage.
		}
	}, [])

	// Briefly highlight rows added live by another Household member.
	useEffect(() => {
		if (isDemo) return
		return subscribeToHouseholdEvents((event) => {
			if (event.userId === currentUserId) return
			if (
				event.type === 'shopping_list_item_added' ||
				event.type === 'shopping_list_generated'
			) {
				liveAddEventPendingRef.current = true
			}
		})
	}, [currentUserId, isDemo])

	useEffect(() => {
		const nextIds = new Set(shoppingList.items.map((item) => item.id))
		if (liveAddEventPendingRef.current) {
			liveAddEventPendingRef.current = false
			const added: string[] = []
			for (const id of nextIds) {
				if (!knownServerIdsRef.current.has(id)) added.push(id)
			}
			if (added.length > 0) {
				setLiveAddedIds((prev) => new Set([...prev, ...added]))
			}
		}
		knownServerIdsRef.current = nextIds
	}, [shoppingList.items])

	useEffect(() => {
		if (liveAddedIds.size === 0) return
		const timer = setTimeout(() => setLiveAddedIds(new Set()), 3000)
		return () => clearTimeout(timer)
	}, [liveAddedIds])

	function toggleCheckedExpanded() {
		setCheckedExpanded((prev) => {
			const next = !prev
			try {
				sessionStorage.setItem(CHECKED_EXPANDED_KEY, String(next))
			} catch {
				// Ignore blocked sessionStorage.
			}
			return next
		})
	}

	function toggleLaterExpanded() {
		setLaterExpanded((prev) => {
			const next = !prev
			try {
				sessionStorage.setItem(LATER_EXPANDED_KEY, String(next))
			} catch {
				// Ignore blocked sessionStorage.
			}
			return next
		})
	}

	// Auto-clear voice highlights after 60 seconds
	useEffect(() => {
		if (voiceAddedNames.size === 0) return
		const timer = setTimeout(() => setVoiceAddedNames(new Set()), 60_000)
		return () => clearTimeout(timer)
	}, [voiceAddedNames])

	const handleShowQuantity = useCallback(() => setQuickAddOpen(true), [])
	const handleVoiceItemsAdded = useCallback((names: string[]) => {
		setVoiceAddedNames(
			(prev) => new Set([...prev, ...names.map((n) => n.toLowerCase().trim())]),
		)
	}, [])
	const {
		addFetcher: quickAddFetcher,
		name: qaName,
		setName: setQaName,
		quantity: qaQuantity,
		setQuantity: setQaQuantity,
		unit: qaUnit,
		setUnit: setQaUnit,
		warningDismissed,
		setWarningDismissed,
		inputRef: qaInputRef,
		isRecording,
		isTranscribing,
		startRecording,
		stopRecording,
	} = useShoppingQuickAdd({
		onShowQuantity: handleShowQuantity,
		onVoiceItemsAdded: handleVoiceItemsAdded,
	})

	const pendingAddedItems = usePendingShoppingItems(shoppingList.id)
	const queuedAddsCount = shoppingOutboxManager.getQueuedAdds(
		shoppingList.id,
	).length
	const waitingToSyncCount = checks.pendingIds.length + queuedAddsCount
	// Rows deleted with Undo still waiting stay in the lists, collapsed, so
	// Undo can open them again; nothing counts them.
	const hidden = useHiddenRows()
	const listedItems = mergeOptimisticShoppingItems<PendingShoppingItem>(
		checks.items,
		pendingAddedItems,
	)
	const allItems = listedItems.filter((item) => !hidden.has(item.id))
	const totalItems = allItems.length
	const nextItems = allItems.filter((item) => item.horizon === NEXT_SHOP)
	const laterItems = allItems.filter((item) => item.horizon === LATER)
	const pendingIds = new Set(checks.pendingIds)
	// Once Search has shown it stays for the visit (matching Staples), so a
	// delete that takes the list under the threshold never drops an active query.
	const [searchKept, setSearchKept] = useState(totalItems >= SEARCH_FROM)
	if (totalItems >= SEARCH_FROM && !searchKept) setSearchKept(true)
	const showSearch = searchKept && totalItems > 0
	// Clear any active query once the list empties so the empty state shows
	// instead of "No items matching" and newly added items aren't hidden.
	if (totalItems === 0 && (search || searchOpen)) {
		setSearch('')
		setSearchOpen(false)
	}
	const stickySearchActive = searchOpen && showSearch
	usePinnedHeaderOffset(stickySearchActive ? searchBarRef : titleRowRef, {
		sticky: stickySearchActive,
	})

	// A checked row holds its place for half a second, then folds into
	// Checked (useCheckMoves).
	const moves = useCheckMoves(
		listedItems.map((item) => ({
			id: item.id,
			checked: item.checked,
			resting: checks.savedChecked(item),
			pending: pendingIds.has(item.id),
		})),
	)
	const isMoving = (id: string) => {
		const phase = moves.state.moves.get(id)?.phase
		return phase !== undefined && phase !== 'arriving'
	}

	const searchLower = search.toLowerCase()
	const filterBySearch = (items: typeof allItems) =>
		search
			? items.filter((item) => item.name.toLowerCase().includes(searchLower))
			: items
	// What the lists render: the visible rows plus the collapsed ones.
	const place = (horizon: typeof NEXT_SHOP | typeof LATER, searched = true) =>
		placeShoppingRows(
			(searched ? filterBySearch : (items: typeof allItems) => items)(
				listedItems.filter((item) => item.horizon === horizon),
			),
			moves.state,
			checks.savedChecked,
		)
	const next = place(NEXT_SHOP)
	const later = place(LATER)
	const visible = (rows: typeof next.open) =>
		rows.filter((row) => !hidden.has(row.item.id))
	const openNextShowing = visible(next.open).length > 0
	const doneNextShowing = visible(next.done).length > 0
	const isNextEmpty = !openNextShowing && !doneNextShowing && !search
	const filteredLaterItems = filterBySearch(laterItems)
	const hasSearchResults =
		openNextShowing || doneNextShowing || filteredLaterItems.length > 0
	const showLaterContents =
		laterExpanded || (Boolean(search) && filteredLaterItems.length > 0)
	const showCheckedContents =
		checkedExpanded || (Boolean(search) && doneNextShowing)

	// Counted over every row, whatever the search shows.
	const clearable = (horizon: typeof NEXT_SHOP | typeof LATER) =>
		clearableRows(visible(place(horizon, false).done), pendingIds)
	const clearableNext = clearable(NEXT_SHOP)
	const clearableLater = clearable(LATER)
	const checkedLaterItems = clearableLater.length
	// Follows the circles: a row counts as checked the moment it is tapped.
	const toBuy = nextItems.filter((item) => !item.checked).length

	const doneIds = new Set(
		[...next.done, ...later.done].map((row) => row.item.id),
	)
	// Rows whose check had focus when tapped: the move drops that focus (the
	// fold makes the row inert), so the row takes it back once it lands.
	const [focusFollows, setFocusFollows] = useState<ReadonlySet<string>>(
		() => new Set(),
	)
	const focusFollowed = useCallback(
		(id: string) =>
			setFocusFollows((ids) => {
				if (!ids.has(id)) return ids
				const next = new Set(ids)
				next.delete(id)
				return next
			}),
		[],
	)
	const rowChecks: typeof checks = {
		...checks,
		toggle(item) {
			moves.tap(item.id, doneIds.has(item.id), !item.checked)
			const focusedRow = document.activeElement
				?.closest('[role="group"]')
				?.getAttribute('aria-label')
			if (focusedRow === `${item.name} Shopping item`) {
				if (
					!item.checked &&
					!showCheckedContents &&
					item.horizon === NEXT_SHOP
				) {
					const nextUnchecked = next.open.find(
						(row) => row.item.id !== item.id && !hidden.has(row.item.id),
					)
					requestAnimationFrame(() => {
						if (nextUnchecked) {
							const nextBtn = document.querySelector<HTMLButtonElement>(
								`[aria-label="Check off ${CSS.escape(nextUnchecked.item.name)}"]`,
							)
							if (nextBtn) {
								nextBtn.focus({ preventScroll: true })
								return
							}
						}
						checkedToggleRef.current?.focus({ preventScroll: true })
					})
				} else {
					setFocusFollows((ids) => new Set(ids).add(item.id))
				}
			}
			checks.toggle(item)
		},
	}

	function openSearch() {
		// Focused inside the tap, so iOS raises the keyboard.
		flushSync(() => setSearchOpen(true))
		searchRef.current?.focus()
	}
	function closeSearch() {
		setSearch('')
		setSearchOpen(false)
		magnifierRef.current?.focus()
	}
	function clearSearch() {
		setSearch('')
		searchRef.current?.focus()
	}

	// Determine if we should show a warning (from quick-add fetcher, not route actionData)
	const warningData =
		quickAddFetcher.data &&
		'warningType' in quickAddFetcher.data &&
		quickAddFetcher.data.status === 'warning'
			? quickAddFetcher.data
			: null
	const showWarning = !warningDismissed && warningData != null

	const pickerTrigger =
		'max-md:bg-muted max-md:hover:bg-muted whitespace-nowrap max-md:border-transparent max-md:px-3'

	return (
		// On a phone the list ends clear of the add pill: the pill's 48px with
		// 12px under it reach 60px above the tab bar, and 20px more spare the
		// last row's dots and Later's heading.
		<div className="pb-[calc(var(--bottom-nav-h)+var(--bottom-nav-inset)+5rem)] md:pb-6">
			{!isDemo && <ShoppingListLiveRefresh />}
			{checks.notices.length > 0 && (
				<div className="container-narrow md:container-form pt-3">
					<div
						role="alert"
						className="bg-muted flex items-start gap-2 rounded-lg py-1.5 pr-1 pl-3 text-sm"
					>
						<div className="min-w-0 flex-1 space-y-1 py-2">
							{checks.notices.map((message) => (
								<p key={message}>{message}</p>
							))}
						</div>
						<button
							type="button"
							onClick={checks.dismissNotices}
							aria-label="Dismiss notices"
							className="text-muted-foreground hover:bg-background/60 hover:text-foreground flex size-11 shrink-0 items-center justify-center rounded-full transition-colors"
						>
							<Icon name="cross-1" size="sm" />
						</button>
					</div>
				</div>
			)}
			<div>
				<div className="container-narrow md:container-form pt-4 pb-2 md:py-4">
					<div className="flex flex-wrap items-center gap-x-3 gap-y-2">
						{/* On a phone the title row is the full width, with Shopping |
						    Staples side by side, and From Plan sits under it when a Plan
						    exists. On a wider screen From Plan ends the title row above
						    ShoppingSwitch. */}
						<div
							ref={titleRowRef}
							className="wide:flex-1 flex min-w-0 items-center gap-3 max-md:w-full"
						>
							<ShoppingTitle active="shopping" className="md:hidden" />
							<TabTitle className="min-w-0 flex-1 max-md:hidden">
								Shopping
							</TabTitle>
							{showSearch && (
								<button
									ref={magnifierRef}
									type="button"
									onClick={searchOpen ? closeSearch : openSearch}
									aria-label="Search Shopping"
									aria-expanded={searchOpen}
									aria-controls="shopping-search"
									// On a phone the glyph ends on the content edge, and the
									// 44px target reaches into the gutter. Wider, From Plan
									// follows it. Its fill shows under the pointer only while
									// the field is shut, so it goes on the click that opens it.
									className="text-primary active:bg-muted not-aria-expanded:desktop:hover:bg-muted wide:mr-0 -mr-3 ml-auto flex size-11 shrink-0 items-center justify-center rounded-full print:md:hidden"
								>
									<Icon name="magnifying-glass" className="size-5" />
								</button>
							)}
						</div>
						{hasMealPlan && !isNextEmpty && (
							<div className="wide:ml-auto flex flex-wrap items-center gap-x-3 gap-y-2 max-md:w-full">
								<ShoppingPlanPicker
									weeks={weeksWithPlans}
									triggerClassName={pickerTrigger}
								/>
							</div>
						)}
					</div>
					<ShoppingSwitch
						active="shopping"
						className="mt-3 mb-0 max-md:hidden print:hidden"
					/>
					{!isOnline && (
						<p
							role="status"
							aria-live="polite"
							data-testid="shopping-offline-strip"
							className="bg-muted text-muted-foreground mt-3 rounded-md px-3 py-2 text-sm print:hidden"
						>
							{waitingToSyncCount > 0
								? `Offline · ${waitingToSyncCount} ${waitingToSyncCount === 1 ? 'change' : 'changes'} waiting to sync`
								: 'Offline · changes sync when you reconnect'}
						</p>
					)}
				</div>
			</div>

			<div className="container-narrow md:container-form py-4 max-md:pt-2">
				{/* From 768px only; the floating add pill replaces it on a phone.
				    Its fields and buttons are compact, and 44px on a touch screen
				    (never on paper), and the + ends on the column's edge as the
				    rows' dots do. */}
				<div className="border-border/30 mb-2 hidden border-b md:block">
					{showWarning && (
						<WarningBanner
							actionData={warningData}
							onDismiss={() => setWarningDismissed(true)}
							onMoved={() => {
								setQaName('')
								setQaQuantity('')
								setQaUnit('')
							}}
							addAnywayDisabled={quickAddFetcher.state !== 'idle'}
							onAddAnyway={() => {
								if (quickAddFetcher.state !== 'idle') return
								const fd = new FormData()
								fd.set('originClientId', getHouseholdClientId())
								fd.set('intent', 'add')
								fd.set('horizon', NEXT_SHOP)
								fd.set('force', 'true')
								fd.set('name', qaName)
								if (qaQuantity) fd.set('quantity', qaQuantity)
								if (qaUnit) fd.set('unit', qaUnit)
								void quickAddFetcher.submit(fd, { method: 'POST' })
							}}
						/>
					)}

					<quickAddFetcher.Form
						method="POST"
						onSubmit={(e) => {
							const trimmed = qaName.trim()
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
								let parsedQty = qaQuantity.trim() || null
								let parsedUnit = qaUnit.trim() || null
								if (!parsedQty) {
									const parsed = parseTypedItem(trimmed)
									if (parsed?.name) {
										parsedName = parsed.name
										parsedQty = parsed.quantity || null
										parsedUnit = parsed.unit || parsedUnit
									}
								}
								setQaName('')
								setQaQuantity('')
								setQaUnit('')
								setWarningDismissed(false)
								qaInputRef.current?.focus()
								void shoppingOutboxManager
									.enqueueAdd({
										listId: shoppingList.id,
										name: parsedName,
										quantity: parsedQty,
										unit: parsedUnit,
										horizon: NEXT_SHOP,
									})
									.catch(() => {})
							}
						}}
					>
						<HouseholdClientInput />
						<input type="hidden" name="intent" value="add" />
						<input type="hidden" name="horizon" value={NEXT_SHOP} />
						<div className="flex items-center gap-2">
							<div className="min-w-0 flex-1">
								<Input
									ref={qaInputRef}
									name="name"
									value={qaName}
									onChange={(e) => {
										setQaName(e.target.value)
										setWarningDismissed(false)
									}}
									placeholder="Add an item…"
									enterKeyHint="go"
									autoCapitalize="none"
									className="wide:pointer-coarse:h-11 h-10 border-0 bg-transparent px-0 shadow-none focus-visible:ring-0"
								/>
							</div>
							{!quickAddOpen && (
								<button
									type="button"
									onClick={() => setQuickAddOpen(true)}
									className="text-muted-foreground hover:text-foreground wide:pointer-coarse:-mx-2 wide:pointer-coarse:flex wide:pointer-coarse:min-h-11 wide:pointer-coarse:items-center wide:pointer-coarse:px-2 shrink-0 text-sm"
								>
									+ Qty
								</button>
							)}
							<button
								type="button"
								onClick={isRecording ? stopRecording : startRecording}
								disabled={isTranscribing || (!isOnline && !isRecording)}
								className={cn(
									'wide:pointer-coarse:size-11 flex size-8 shrink-0 items-center justify-center rounded-full transition-colors disabled:opacity-50',
									isRecording
										? 'bg-destructive text-destructive-foreground animate-pulse'
										: 'text-muted-foreground hover:bg-muted hover:text-foreground',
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
									<Icon name="microphone" className="size-4" />
								)}
							</button>
							<button
								type="submit"
								disabled={!qaName.trim() || quickAddFetcher.state !== 'idle'}
								className="text-muted-foreground hover:bg-muted hover:text-foreground wide:pointer-coarse:size-11 wide:pointer-coarse:-mr-3 wide:pointer-fine:-mr-1.5 flex size-8 shrink-0 items-center justify-center rounded-full transition-colors disabled:opacity-50"
								aria-label="Add to Next shop"
							>
								<Icon name="plus" className="size-5" />
							</button>
						</div>
						{quickAddOpen && (
							<div className="flex items-center gap-3 pb-1">
								<div className="min-w-0 flex-1">
									<Input
										name="quantity"
										value={qaQuantity}
										onChange={(e) => setQaQuantity(e.target.value)}
										placeholder="Qty"
										enterKeyHint="go"
										className="wide:pointer-coarse:h-11 h-8 border-0 bg-transparent px-0 text-base shadow-none focus-visible:ring-0"
									/>
								</div>
								<div className="min-w-0 flex-1">
									<Input
										name="unit"
										value={qaUnit}
										onChange={(e) => setQaUnit(e.target.value)}
										placeholder="Unit"
										enterKeyHint="go"
										autoCapitalize="none"
										autoCorrect="off"
										className="wide:pointer-coarse:h-11 h-8 border-0 bg-transparent px-0 text-base shadow-none focus-visible:ring-0"
									/>
								</div>
								<button
									type="button"
									onClick={() => setQuickAddOpen(false)}
									className="text-muted-foreground hover:text-foreground wide:pointer-coarse:-mx-2 wide:pointer-coarse:flex wide:pointer-coarse:min-h-11 wide:pointer-coarse:items-center wide:pointer-coarse:px-2 shrink-0 text-sm"
								>
									Hide
								</button>
							</div>
						)}
					</quickAddFetcher.Form>
				</div>

				{showSearch && (
					<div
						ref={searchBarRef}
						id="shopping-search"
						data-pinned-header={stickySearchActive ? '' : undefined}
						className={cn(
							'bg-background border-border/50 sticky top-(--safe-top) z-30 -mx-4 mt-2 flex items-center gap-1 border-b px-4 py-2 sm:max-md:-mx-8 sm:max-md:px-8 md:top-[var(--pinned-header-bottom,0px)] md:mx-0 md:border-b-0 md:px-0',
							// A wide printed page shows it from SEARCH_FROM rows.
							!searchOpen && 'wide:hidden max-md:hidden',
						)}
					>
						<div className="relative min-w-0 flex-1">
							<Icon
								name="magnifying-glass"
								size="sm"
								className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 -translate-y-1/2"
							/>
							<Input
								ref={searchRef}
								type="search"
								inputMode="search"
								enterKeyHint="search"
								placeholder="Search Shopping…"
								value={search}
								onChange={(e) => setSearch(e.target.value)}
								onKeyDown={(e) => {
									if (e.key !== 'Escape') return
									// Escape puts the field away, as Done does.
									e.preventDefault()
									closeSearch()
								}}
								className={cn(
									'pl-9 [&::-webkit-search-cancel-button]:hidden',
									search && 'pr-11',
								)}
							/>
							{search ? (
								<button
									type="button"
									aria-label="Clear the search field"
									onMouseDown={(event) => event.preventDefault()}
									onClick={clearSearch}
									className="text-muted-foreground hover:text-foreground absolute inset-y-0 right-0 flex w-11 items-center justify-center transition-opacity active:opacity-60"
								>
									<Icon name="cross-1" size="sm" />
								</button>
							) : null}
						</div>
						<button
							type="button"
							onClick={closeSearch}
							className="text-primary -mr-3 flex min-h-11 shrink-0 items-center px-3 text-base font-medium print:md:hidden"
						>
							Done
						</button>
					</div>
				)}

				{search && !hasSearchResults ? (
					<div className="py-12 text-center">
						<h2 className="font-serif text-xl">
							No items matching &ldquo;{search}&rdquo;
						</h2>
						<Button
							type="button"
							variant="outline"
							className="mt-4"
							onClick={clearSearch}
						>
							Clear search
						</Button>
					</div>
				) : (
					<div
						className="mt-2"
						data-shopping-horizon={NEXT_SHOP}
						data-testid="next-shopping-items"
					>
						{!openNextShowing &&
							(doneNextShowing ? (
								!search && (
									<div className="block py-8 text-center print:md:hidden">
										<h2 className="font-serif text-xl">
											Everything is checked
										</h2>
										<p className="text-muted-foreground mx-auto mt-2 max-w-sm text-base">
											Clear the checked items when you are home, or add what you
											forgot.
										</p>
										<ClearCheckedControl
											checked={clearableNext}
											horizon={NEXT_SHOP}
											showCount
										/>
									</div>
								)
							) : !search ? (
								<div className="py-8 text-center">
									<h2 className="font-serif text-xl">Nothing in Next shop</h2>
									<p className="text-muted-foreground mx-auto mt-2 max-w-sm text-base">
										{hasMealPlan ? (
											'Pick Meals from your Plan, or add an item by hand.'
										) : (
											<>
												<Link
													to="/plan"
													className="text-primary font-medium underline underline-offset-2"
												>
													Plan a Meal
												</Link>{' '}
												or add an item by hand.
											</>
										)}
									</p>
									<div className="mt-4 flex flex-wrap items-center justify-center gap-3">
										{hasMealPlan && (
											<ShoppingPlanPicker
												weeks={weeksWithPlans}
												triggerClassName={pickerTrigger}
											/>
										)}
										<Link
											to="/staples"
											className="text-muted-foreground hover:text-foreground inline-flex min-h-11 items-center text-sm underline underline-offset-2"
										>
											From Staples
										</Link>
									</div>
								</div>
							) : null)}
						{next.open.length + next.done.length > 0 && (
							// One keyed list, so a row its check moves stays the same
							// element. On a screen the checked rows sit under their own
							// heading; a wide printed page carries them on the list.
							<ShoppingItems
								checks={rowChecks}
								rows={[
									...next.open.map((row) => ({
										...row,
										group: 'to-buy' as const,
									})),
									...next.done.map((row) => ({
										...row,
										group: 'checked' as const,
									})),
								]}
								voiceAddedNames={voiceAddedNames}
								liveAddedIds={liveAddedIds}
								moving={isMoving}
								focusFollows={focusFollows}
								onFocusFollowed={focusFollowed}
								checkedCollapsed={!showCheckedContents}
								checkedHeading={
									doneNextShowing && (
										<div
											data-shopping-checked-heading=""
											className="border-border mt-6 flex min-h-11 items-center gap-2 border-b print:md:hidden"
										>
											<h2 className="flex min-w-0">
												<button
													ref={checkedToggleRef}
													type="button"
													onClick={toggleCheckedExpanded}
													aria-expanded={showCheckedContents}
													className="text-label/normal hover:bg-muted/50 -mx-2 flex min-h-11 items-center gap-1.5 rounded-md px-2 text-left font-semibold"
												>
													<span>Checked</span>
													<Icon
														name="chevron-down"
														size="sm"
														aria-hidden
														className={cn(
															'text-muted-foreground transition-transform',
															showCheckedContents && 'rotate-180',
														)}
													/>
												</button>
											</h2>
											<span className="text-muted-foreground text-label/normal tabular-nums">
												{nextItems.length - toBuy} of {nextItems.length}
											</span>
											{!search && (
												<ClearCheckedControl
													checked={clearableNext}
													horizon={NEXT_SHOP}
													inHeading
												/>
											)}
										</div>
									)
								}
							/>
						)}
						{!search && (
							<div className="hidden print:md:block">
								<ClearCheckedControl
									checked={clearableNext}
									horizon={NEXT_SHOP}
								/>
							</div>
						)}
					</div>
				)}

				{laterItems.length > 0 && (
					<section className="border-border/50 mt-8 border-t pt-3">
						<button
							type="button"
							// The heading starts on the content edge, like the list
							// above; the hover fill reaches past it.
							className="hover:bg-muted/50 -mx-2 flex min-h-11 w-[calc(100%+1rem)] items-center gap-2 rounded-md px-2 text-left"
							onClick={toggleLaterExpanded}
							aria-expanded={showLaterContents}
							aria-controls="later-shopping-items"
						>
							<h2 className="font-serif text-lg">Later</h2>
							<span className="text-muted-foreground text-sm tabular-nums">
								({laterItems.length})
							</span>
							<Icon
								name="chevron-down"
								size="sm"
								className={cn(
									'text-muted-foreground transition-transform',
									showLaterContents && 'rotate-180',
								)}
							/>
							{checkedLaterItems > 0 && (
								<span className="text-muted-foreground ml-auto text-xs tabular-nums">
									{checkedLaterItems} checked
								</span>
							)}
						</button>
						{showLaterContents && (
							<div id="later-shopping-items" data-shopping-horizon={LATER}>
								{filteredLaterItems.length > 0 ? (
									// Later keeps its checked rows in its own list.
									<ShoppingItems
										checks={rowChecks}
										rows={[...later.open, ...later.done]}
										voiceAddedNames={voiceAddedNames}
										liveAddedIds={liveAddedIds}
										moving={isMoving}
										focusFollows={focusFollows}
										onFocusFollowed={focusFollowed}
									/>
								) : (
									<p className="text-muted-foreground py-6 text-center text-sm">
										Nothing in Later
									</p>
								)}
								{!search && (
									<ClearCheckedControl
										checked={clearableLater}
										horizon={LATER}
									/>
								)}
							</div>
						)}
					</section>
				)}
			</div>

			<ShoppingAddBar
				listId={shoppingList.id}
				open={addSheetOpen}
				onOpenChange={setAddSheetOpen}
				onVoiceItemsAdded={handleVoiceItemsAdded}
			/>
		</div>
	)
}
