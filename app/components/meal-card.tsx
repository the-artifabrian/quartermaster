import { Img } from 'openimg/react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useFetcher, useSearchParams } from 'react-router'
import {
	addedToExistingMessage,
	skippedCheckedMessage,
} from '#app/utils/meal-shopping-messages.ts'
import { getHouseholdClientId } from '#app/utils/household-client.tsx'
import { toast } from 'sonner'
import {
	PlanChoiceRequestState,
	type PlanChoices,
} from '#app/components/plan-choices.tsx'
import {
	useDeleteWithUndo,
	useEnteringRows,
	useHiddenRows,
} from '#app/components/undo-delete.tsx'
import { Button } from '#app/components/ui/button.tsx'
import { CheckCircle } from '#app/components/ui/check-circle.tsx'
import { Chip } from '#app/components/ui/chip.tsx'
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from '#app/components/ui/dropdown-menu.tsx'
import { Icon } from '#app/components/ui/icon.tsx'
import { Input } from '#app/components/ui/input.tsx'
import { Label } from '#app/components/ui/label.tsx'
import { ResponsiveOverlay } from '#app/components/ui/responsive-overlay.tsx'
import { RowCollapse } from '#app/components/ui/row-collapse.tsx'
import { useFetcherSettled } from '#app/hooks/use-fetcher-settled.ts'
import {
	addDaysUTC,
	formatShortDay,
	MEAL_TYPE_LABELS,
	type MealType,
	parseDate,
	serializeDate,
} from '#app/utils/date.ts'
import { buildMealMoveFields, isMealMoveNoOp } from '#app/utils/meal-move.ts'
import { IMG_SIZES } from '#app/utils/image-route.ts'
import { cn } from '#app/utils/misc.tsx'
import { mealPhoto } from '#app/utils/plan-day-swipe.ts'
import { formatServingTime } from '#app/utils/serving-time.ts'
import { haptic } from '#app/utils/shell-bridge.ts'
import { MealDetailsForm } from './meal-details-form.tsx'
import {
	AGENDA_CONTROLS,
	AGENDA_ICON_BUTTON,
	buildMealRows,
	COOKED_TOGGLE,
	DAY_COOKED_TOGGLE,
	ItemRow,
	type MealRow,
	NoteRow,
} from './meal-item-row.tsx'
import { PushLink } from './push-link.tsx'
import { RecipeSelector } from './recipe-selector.tsx'

export type PlanMealItem = {
	id: string
	recipeTitle: string
	scaleMultiplier: number
	cooked: boolean
	/// Frozen display note copied from the Menu card.
	note: string | null
	order: number
	sectionId: string | null
	recipe: {
		id: string
		title: string
		yieldAmount: number | null
		yieldLabel: string | null
		totalTime: number | null
		image: { objectKey: string } | null
	} | null
}

export type PlanMealNote = {
	id: string
	text: string
	order: number
	sectionId: string | null
	shoppingLines: Array<{
		id: string
		name: string
		quantity: string | null
		unit: string | null
	}>
}

export type PlanMeal = {
	id: string
	dateStr: string
	label: string | null
	servingAt: string | null
	servingTimeZone: string | null
	genericText: string | null
	completed: boolean
	guestCount: number | null
	sourceMenu: { id: string; title: string } | null
	/// Frozen Menu snapshot structure. Empty for planner-created Meals.
	sections: Array<{ id: string; name: string | null }>
	noteItems: PlanMealNote[]
	/// True once the Meal has been added to Shopping.
	addedToShopping: boolean
	/// True when the Meal's Shopping contributions are stale/changed vs current demand.
	shoppingNeedsUpdate?: boolean
	items: PlanMealItem[]
}

export function mealLabelText(label: string) {
	return MEAL_TYPE_LABELS[label as MealType] ?? label
}

/**
 * Where a Meal shows: `day` is a phone's one picked day, `agenda` the desktop
 * week. Each mounts its own Meals, so the two can differ.
 */
export type MealLayout = 'day' | 'agenda'

/** A 44px icon button in a Meal's label line on a phone's day. */
const DAY_LINE_BUTTON =
	'text-muted-foreground hover:text-foreground active:text-foreground flex size-11 shrink-0 items-center justify-center transition-colors'

/**
 * Builds the 7 rolling day chips starting from `today` (matching AddToPlanPicker)
 * for `Move to…`. Falls back to the rendered `weekDays` if `today` is absent.
 */
export type RollingMoveDay = {
	dateStr: string
	label: string
	isCurrent: boolean
	hasMeals: boolean
}

export function getRollingMoveDays({
	today,
	currentDateStr,
	fallbackWeekDays = [],
	daysWithMeals,
}: {
	today?: string
	currentDateStr: string
	fallbackWeekDays?: Date[]
	daysWithMeals?: ReadonlySet<string>
}): RollingMoveDay[] {
	if (today) {
		const todayUTC = parseDate(today)
		return Array.from({ length: 7 }, (_, i) => {
			const date = addDaysUTC(todayUTC, i)
			const dateStr = serializeDate(date)
			const label =
				i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : formatShortDay(date)
			return {
				dateStr,
				label,
				isCurrent: dateStr === currentDateStr,
				hasMeals: daysWithMeals?.has(dateStr) ?? false,
			}
		})
	}
	return fallbackWeekDays.map((date) => {
		const dateStr = serializeDate(date)
		return {
			dateStr,
			label: formatShortDay(date),
			isCurrent: dateStr === currentDateStr,
			hasMeals: daysWithMeals?.has(dateStr) ?? false,
		}
	})
}

export function MealCard({
	meal,
	choices,
	canMoveUp,
	canMoveDown,
	layout,
	heroPhotoKey,
	weekDays = [],
	daysWithMeals,
	today,
	onMoveMeal,
	onSubmitMealDetailsMove,
}: {
	meal: PlanMeal
	choices: PlanChoices
	canMoveUp: boolean
	canMoveDown: boolean
	layout: MealLayout
	/** When set by the day view, overrides whether this Meal renders the day hero photo. */
	heroPhotoKey?: string | null
	weekDays?: Date[]
	daysWithMeals?: ReadonlySet<string>
	today?: string
	onMoveMeal?: (meal: PlanMeal, mealName: string, targetDateStr: string) => void
	onSubmitMealDetailsMove?: (
		meal: PlanMeal,
		mealName: string,
		formData: FormData,
	) => boolean
}) {
	const day = layout === 'day'
	const moveFetcher = useFetcher()
	const [searchParams] = useSearchParams()
	const targetMealId = searchParams.get('mealId')
	const cardRef = useRef<HTMLDivElement>(null)
	useEffect(() => {
		const card = cardRef.current
		// Both responsive calendars are mounted; only focus the visible copy.
		if (targetMealId === meal.id && card?.getClientRects().length) {
			card.focus({ preventScroll: true })
			card.scrollIntoView({ block: 'center' })
		}
	}, [targetMealId, meal.id, meal.dateStr])
	const mealCookedFetcher = useFetcher<{
		status: 'success' | 'gone' | 'error'
		offline?: boolean
	}>()
	const deleteWithUndo = useDeleteWithUndo()
	const addRecipeFetcher = useFetcher<{
		status: 'success' | 'gone' | 'error'
		offline?: boolean
	}>()
	const lastAddedRecipeTitle = useRef('')
	const addToShoppingFetcher = useFetcher<{
		status: 'success' | 'gone' | 'error'
		offline?: boolean
		refreshed?: boolean
		shopping?: {
			createdRowCount: number
			attachedCount?: number
			alreadyContributedCount?: number
			updatedContributionCount?: number
			removedContributionCount?: number
			promotedRowCount?: number
			skippedCheckedNames?: string[]
		}
	}>()
	const [addingRecipe, setAddingRecipe] = useState(false)
	// Each open starts a fresh picker or form, even one that reopens a sheet
	// still leaving. One count each, so opening one leaves the other alone.
	const [recipeOpens, setRecipeOpens] = useState(0)
	const [detailsOpens, setDetailsOpens] = useState(0)
	const addRecipeButtonRef = useRef<HTMLButtonElement>(null)
	const recipePanelRef = useRef<HTMLDivElement>(null)
	// Edit details' sheet hands focus back here: its menu item is gone.
	const menuTriggerRef = useRef<HTMLButtonElement>(null)
	// Closing the picker unmounts whatever had focus; hand focus back to the
	// button that opened it instead of dropping it on the page.
	const restoreAddRecipeFocus = useRef(false)
	useEffect(() => {
		if (!addingRecipe && restoreAddRecipeFocus.current) {
			restoreAddRecipeFocus.current = false
			addRecipeButtonRef.current?.focus()
		}
	}, [addingRecipe])
	function closeRecipePicker() {
		restoreAddRecipeFocus.current = true
		setAddingRecipe(false)
	}
	const [editingDetails, setEditingDetails] = useState(false)
	const [movingToDay, setMovingToDay] = useState(false)
	const [moveOtherDate, setMoveOtherDate] = useState(meal.dateStr)
	const [menuOpen, setMenuOpen] = useState(false)
	const menuPointer = useRef<string | null>(null)

	const isText = meal.genericText != null
	// A Recipe Meal derives completion from its items. A text-only Meal has
	// its own completed flag.
	const optimisticMealCooked = mealCookedFetcher.formData
		? mealCookedFetcher.formData.get('cooked') === 'true'
		: null
	const isComplete =
		optimisticMealCooked ??
		(isText
			? meal.completed
			: meal.items.length > 0 && meal.items.every((item) => item.cooked))

	const timeText =
		meal.servingAt && meal.servingTimeZone
			? formatServingTime(new Date(meal.servingAt), meal.servingTimeZone)
			: null

	const rows = isText ? [] : buildMealRows(meal)
	const hidden = useHiddenRows()
	const entering = useEnteringRows()
	// On a phone's day, MealPlanCalendar picks the single hero photo across the
	// day (preferring Dinner, otherwise the first photo-bearing Meal).
	const photo = day
		? heroPhotoKey !== undefined
			? heroPhotoKey
			: mealPhoto(
					{
						label: meal.label,
						items: rows.flatMap((row) =>
							row.kind === 'recipe' ? [row.item] : [],
						),
					},
					hidden,
				)
		: null
	// A Meal with nothing for its label line and one dish has no separate
	// label row: its + and dots end the dish's row, or a typed Meal's row.
	// This keeps both phone and desktop compact and free of an empty 44px row.
	const hasOtherLabelText = Boolean(
		meal.label || timeText || meal.guestCount != null || meal.sourceMenu,
	)
	const hasLabelText = hasOtherLabelText || meal.addedToShopping
	const shownRows = rows.filter(
		(row) => !(row.kind === 'recipe' && hidden.has(row.item.id)),
	)
	const onlyRow = shownRows.length === 1 ? shownRows[0] : undefined
	const controlsRowKey = hasLabelText
		? null
		: isText
			? 'text'
			: onlyRow?.kind === 'recipe'
				? onlyRow.key
				: null
	const visibleItemCount = meal.items.filter(
		(item) => !hidden.has(item.id),
	).length
	// The toast names the Meal as a person would: its text, its one Recipe or
	// its label; anything else is "the Meal".
	const mealToastName = isText
		? meal.genericText
		: meal.items.length === 1
			? meal.items[0]!.recipeTitle
			: meal.label
				? mealLabelText(meal.label)
				: 'the Meal'
	// Goes at once, with Undo.
	function deleteMeal(removeShoppingContributions: boolean) {
		deleteWithUndo({
			key: `meal:${meal.id}`,
			hides: [meal.id],
			what: 'the Meal',
			message: removeShoppingContributions
				? `Deleted ${mealToastName} and its Shopping amounts`
				: `Deleted ${mealToastName}`,
			request: {
				intent: 'delete-meal',
				mealId: meal.id,
				removeShoppingContributions,
			},
		})
	}
	const mealActionName = isText
		? meal.genericText
		: meal.items.length === 1
			? meal.items[0]!.recipeTitle
			: meal.label
				? mealLabelText(meal.label)
				: meal.items.length === 0
					? 'this Meal'
					: `${meal.items.length}-recipe Meal`
	const hasShoppingDemand =
		meal.items.length > 0 ||
		meal.noteItems.some((note) => note.shoppingLines.length > 0)

	// Toast once Add to Shopping, Add Recipe, or Mark cooked fails/loses its Meal.
	useFetcherSettled(mealCookedFetcher, (data) => {
		if (data?.status === 'gone') {
			toast.info('That Meal was just deleted.')
			return
		}
		if (data?.status === 'error') {
			toast.error(
				data.offline
					? `You’re offline, so ${mealActionName} wasn’t updated.`
					: `Couldn’t update ${mealActionName}. Try again.`,
			)
		}
	})

	useFetcherSettled(addRecipeFetcher, (data) => {
		if (data?.status === 'gone') {
			toast.info('That Meal was just deleted.')
			return
		}
		if (data?.status === 'error') {
			const name = lastAddedRecipeTitle.current || 'that Recipe'
			toast.error(
				data.offline
					? `You’re offline, so ${name} wasn’t added.`
					: `Couldn’t add ${name}. Try again.`,
			)
		}
	})

	useFetcherSettled(addToShoppingFetcher, (data) => {
		// Someone deleted the Meal while this add ran; the Plan reloads
		// without it.
		if (data?.status === 'gone') {
			toast.info('That Meal was just deleted.')
			return
		}
		if (data?.status === 'error') {
			toast.error(
				data.offline
					? 'You’re offline, so Shopping wasn’t updated.'
					: 'Couldn’t update Shopping. Try again.',
			)
			return
		}
		if (data?.status === 'success' && data.shopping) {
			if (data.refreshed) {
				const changed =
					data.shopping.createdRowCount +
					(data.shopping.attachedCount ?? 0) +
					(data.shopping.updatedContributionCount ?? 0) +
					(data.shopping.removedContributionCount ?? 0) +
					(data.shopping.promotedRowCount ?? 0)
				const skippedNames = data.shopping.skippedCheckedNames ?? []
				if (changed > 0) {
					toast.success(
						skippedCheckedMessage(skippedNames, { afterChanges: true }) ??
							'Shopping updated',
					)
				} else if (skippedNames.length > 0) {
					toast.info(skippedCheckedMessage(skippedNames))
				} else toast.info('Shopping is up to date')
				return
			}
			const { createdRowCount, attachedCount, alreadyContributedCount } =
				data.shopping
			if (createdRowCount > 0) {
				toast.success(
					`Added ${createdRowCount} item${createdRowCount === 1 ? '' : 's'} to Next shop`,
				)
			} else if ((attachedCount ?? 0) > 0) {
				// The amounts joined rows already there, which now show more.
				toast.success(addedToExistingMessage(attachedCount ?? 0))
			} else if ((alreadyContributedCount ?? 0) > 0) {
				toast.info('This Meal is already on Next shop')
			} else {
				toast.info('Nothing to add to Next shop')
			}
		}
	})

	function renderRecipePicker(inSheet: boolean) {
		return choices.state.status === 'success' ? (
			<RecipeSelector
				key={recipeOpens}
				recipes={choices.state.recipes}
				weekStart={choices.state.weekStart}
				date={new Date(meal.dateStr + 'T00:00:00.000Z')}
				excludeRecipeIds={meal.items.flatMap((item) => item.recipe?.id ?? [])}
				onCancel={closeRecipePicker}
				// A sheet has its own Close.
				showClose={!inSheet}
				autoFocus={!inSheet}
				inSheet={inSheet}
				onPick={(recipe) => {
					lastAddedRecipeTitle.current = recipe.title
					void addRecipeFetcher.submit(
						{
							intent: 'addRecipeToMeal',
							mealId: meal.id,
							recipeId: recipe.id,
						},
						{ method: 'POST' },
					)
					closeRecipePicker()
				}}
			/>
		) : (
			<PlanChoiceRequestState
				state={choices.state.status}
				onRetry={choices.load}
				onCancel={inSheet ? undefined : closeRecipePicker}
				subject="Recipes"
			/>
		)
	}

	function moveToDate(targetDateStr: string) {
		setMovingToDay(false)
		if (isMealMoveNoOp(meal.dateStr, targetDateStr)) return
		if (onMoveMeal) {
			onMoveMeal(meal, mealToastName ?? 'the Meal', targetDateStr)
			return
		}
		void moveFetcher.submit(buildMealMoveFields(meal, targetDateStr), {
			method: 'POST',
			action: '/plan',
		})
	}
	function submitMealCooked(cooked: boolean) {
		haptic(cooked ? 'success' : 'selection')
		void mealCookedFetcher.submit(
			{ intent: 'setMealCooked', mealId: meal.id, cooked: String(cooked) },
			{ method: 'POST' },
		)
	}

	// On a phone's day every Meal has its label line, for Add Recipe and the
	// dots, whether or not it has a label to show.
	const actions = (
		<DropdownMenu modal={false} open={menuOpen} onOpenChange={setMenuOpen}>
			<DropdownMenuTrigger asChild>
				<button
					ref={menuTriggerRef}
					type="button"
					// Radix opens a menu on pointerdown. A finger opens it on the
					// tap instead, so a scroll that starts on the button leaves
					// it shut.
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
					// On a phone's day the glyph ends on the content edge; in the
					// agenda it takes the controls column's last slot.
					className={
						day
							? cn(DAY_LINE_BUTTON, '-mr-3')
							: cn(AGENDA_ICON_BUTTON, 'col-start-2')
					}
					aria-label={`Meal actions for ${mealActionName}`}
				>
					<Icon
						name="dots-horizontal"
						className={day ? 'size-5' : 'size-3.5'}
					/>
				</button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end">
				{canMoveUp ? (
					<DropdownMenuItem
						onSelect={() => {
							void moveFetcher.submit(
								{
									intent: 'moveMeal',
									mealId: meal.id,
									direction: 'up',
								},
								{ method: 'POST' },
							)
						}}
					>
						<Icon name="arrow-up" size="sm" />
						Move earlier
					</DropdownMenuItem>
				) : null}
				{canMoveDown ? (
					<DropdownMenuItem
						onSelect={() => {
							void moveFetcher.submit(
								{
									intent: 'moveMeal',
									mealId: meal.id,
									direction: 'down',
								},
								{ method: 'POST' },
							)
						}}
					>
						<Icon name="arrow-down" size="sm" />
						Move later
					</DropdownMenuItem>
				) : null}
				<DropdownMenuItem
					onSelect={() => {
						setMoveOtherDate(meal.dateStr)
						setMovingToDay(true)
					}}
				>
					<Icon name="calendar" size="sm" />
					Move to…
				</DropdownMenuItem>
				<DropdownMenuSeparator />
				<DropdownMenuItem onSelect={() => submitMealCooked(!isComplete)}>
					<Icon name="check" size="sm" />
					{isComplete ? 'Mark not cooked' : 'Mark cooked'}
				</DropdownMenuItem>
				<DropdownMenuItem
					onSelect={() => {
						setDetailsOpens((count) => count + 1)
						setEditingDetails(true)
					}}
				>
					<Icon name="pencil-1" size="sm" />
					Edit details
				</DropdownMenuItem>
				{/* Planning never changes Shopping by itself: a Meal gets there
				    from this item or from From Plan on Shopping, and a text-only
				    Meal never does. A Meal already on Shopping keeps Update after
				    losing its demand, so the update can clear it. */}
				{!isText && (hasShoppingDemand || meal.addedToShopping) && (
					<DropdownMenuItem
						disabled={addToShoppingFetcher.state !== 'idle'}
						onSelect={() => {
							void addToShoppingFetcher.submit(
								{
									intent: meal.addedToShopping
										? 'refreshMealShopping'
										: 'addMealToShopping',
									mealId: meal.id,
									originClientId: getHouseholdClientId(),
								},
								{ method: 'POST' },
							)
						}}
					>
						<Icon name={meal.addedToShopping ? 'update' : 'cart'} size="sm" />
						{meal.addedToShopping ? 'Update Shopping' : 'Add to Shopping'}
					</DropdownMenuItem>
				)}
				<DropdownMenuSeparator />
				{/* A Meal on Shopping asks what to do with its amounts there. */}
				{meal.addedToShopping ? (
					<>
						<DropdownMenuItem
							variant="destructive"
							onSelect={() => deleteMeal(false)}
						>
							<Icon name="trash" size="sm" />
							Delete, keep Shopping as is
						</DropdownMenuItem>
						<DropdownMenuItem
							variant="destructive"
							onSelect={() => deleteMeal(true)}
						>
							<Icon name="trash" size="sm" />
							Delete with its Shopping amounts
						</DropdownMenuItem>
					</>
				) : (
					<DropdownMenuItem
						variant="destructive"
						onSelect={() => deleteMeal(false)}
					>
						<Icon name="trash" size="sm" />
						Delete
					</DropdownMenuItem>
				)}
			</DropdownMenuContent>
		</DropdownMenu>
	)

	const addRecipeButtonProps = {
		ref: addRecipeButtonRef,
		type: 'button' as const,
		onClick: () => {
			// The + stays beside the dots while the picker is open in place; a
			// second press keeps what was typed and goes back to the search.
			if (addingRecipe && recipePanelRef.current) {
				recipePanelRef.current.querySelector('input')?.focus()
				return
			}
			choices.load()
			setRecipeOpens((count) => count + 1)
			setAddingRecipe(true)
		},
		'aria-label': `Add Recipe to ${mealActionName}`,
	}

	// The + and the dots move between the label line and the dish row when a
	// Meal of one dish gets another, or one of two goes. Whichever had focus
	// has it again after the move, read before the old one leaves the page.
	const controlsOnRow = controlsRowKey != null
	const [placement, setPlacement] = useState(controlsOnRow)
	const refocus = useRef<'plus' | 'dots' | null>(null)
	if (placement !== controlsOnRow) {
		setPlacement(controlsOnRow)
		const focused =
			typeof document === 'undefined' ? null : document.activeElement
		refocus.current =
			focused && focused === addRecipeButtonRef.current
				? 'plus'
				: focused && focused === menuTriggerRef.current
					? 'dots'
					: null
	}
	useLayoutEffect(() => {
		const control = refocus.current
		refocus.current = null
		if (control === 'plus') addRecipeButtonRef.current?.focus()
		if (control === 'dots') menuTriggerRef.current?.focus()
	}, [controlsOnRow])
	// The trash leaves with its dish; focus goes to the Meal's dots, wherever
	// they now sit, rather than drop to the page.
	function focusDotsAfterRemove() {
		requestAnimationFrame(() => menuTriggerRef.current?.focus())
	}

	// The + and the dots in the agenda's controls column.
	const agendaControls = (
		<>
			{isText ? null : (
				<button
					{...addRecipeButtonProps}
					className={cn(AGENDA_ICON_BUTTON, 'col-start-1')}
				>
					<Icon name="plus" className="size-3.5" />
				</button>
			)}
			{actions}
		</>
	)

	const dayControls = (
		<>
			{isText ? null : (
				<button {...addRecipeButtonProps} className={DAY_LINE_BUTTON}>
					<Icon name="plus" className="size-5" />
				</button>
			)}
			{actions}
		</>
	)

	const moveDays = getRollingMoveDays({
		today,
		currentDateStr: meal.dateStr,
		fallbackWeekDays: weekDays,
		daysWithMeals,
	})

	const cookedCircle = (
		<button
			type="button"
			onClick={() => submitMealCooked(!isComplete)}
			className={cn(
				day ? DAY_COOKED_TOGGLE : COOKED_TOGGLE,
				day && controlsRowKey === 'text' && 'mr-0',
			)}
			aria-label={
				isComplete
					? `Mark ${mealActionName} not cooked`
					: `Mark ${mealActionName} cooked`
			}
		>
			<CheckCircle
				checked={isComplete}
				className={cn(
					'group-active/cooked:scale-[0.97]',
					!day && 'size-5',
					!isComplete &&
						(day
							? 'group-hover/cooked:border-primary'
							: 'hover:border-primary'),
				)}
			/>
		</button>
	)

	return (
		<div
			ref={cardRef}
			tabIndex={-1}
			data-meal-id={meal.id}
			// A flat row under the day heading; the day draws the dividers
			// between Meals (MealCards).
			className={cn(
				'group focus-visible:ring-ring relative rounded-sm focus-visible:ring-2',
				day ? 'pb-2' : 'py-3 md:py-1',
			)}
		>
			{/* Header: optional label, time and guests on the left (display only,
			    never what orders the day), controls on the right. In the agenda
			    a line with only the controls stays off paper. */}
			{controlsRowKey == null ? (
				<div
					className={cn(
						'flex items-center',
						day ? '-mb-1 min-h-11' : 'min-h-7 gap-2',
						!day && !hasLabelText && 'print:hidden',
					)}
				>
					<div className="text-muted-foreground text-label flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 font-semibold">
						{meal.label ? <span>{mealLabelText(meal.label)}</span> : null}
						{timeText && (
							<span className="inline-flex items-center gap-0.5">
								<Icon name="clock" className="size-3" />
								{timeText}
							</span>
						)}
						{meal.guestCount != null && <span>· {meal.guestCount} guests</span>}
						{/* Where the snapshot came from: a link, not live data. */}
						{meal.sourceMenu && (
							<PushLink
								to={`/recipes/menus/${meal.sourceMenu.id}`}
								className="hover:text-foreground inline-flex max-w-full min-w-0 items-center gap-0.5 transition-colors"
							>
								<Icon name="rows" className="size-3 shrink-0" />
								<span className="truncate">{meal.sourceMenu.title}</span>
							</PushLink>
						)}
						{meal.addedToShopping &&
							(meal.shoppingNeedsUpdate ? (
								<span className="inline-flex shrink-0 items-center gap-1">
									{hasOtherLabelText ? (
										<span aria-hidden="true" className="font-normal">
											·
										</span>
									) : null}
									<button
										type="button"
										disabled={addToShoppingFetcher.state !== 'idle'}
										onClick={() => {
											void addToShoppingFetcher.submit(
												{
													intent: 'refreshMealShopping',
													mealId: meal.id,
													originClientId: getHouseholdClientId(),
												},
												{ method: 'POST' },
											)
										}}
										className="text-primary hover:text-primary/80 desktop:min-h-0 desktop:py-0 -my-2 inline-flex min-h-11 items-center gap-1 py-2 font-semibold underline-offset-2 hover:underline disabled:opacity-50"
									>
										<Icon name="update" className="size-3 shrink-0" />
										Update Shopping
									</button>
								</span>
							) : (
								<span className="inline-flex shrink-0 items-center gap-1 font-normal">
									{hasOtherLabelText ? <span aria-hidden="true">·</span> : null}
									<PushLink
										to="/shopping"
										className="hover:text-foreground desktop:min-h-0 desktop:py-0 -my-2 inline-flex min-h-11 items-center gap-1 py-2 underline-offset-2 transition-colors hover:underline"
									>
										<Icon name="cart" className="size-3 shrink-0" />
										On Shopping
									</PushLink>
								</span>
							))}
					</div>

					{/* Add Recipe is a + beside the dots. */}
					{day ? (
						dayControls
					) : (
						<div className={AGENDA_CONTROLS}>{agendaControls}</div>
					)}
				</div>
			) : null}

			{/* Edit details in place opens under the label line, or above the
			    dishes of a Meal without one. It keeps this one place, so a save
			    that adds or removes the label line still closes it. */}
			<ResponsiveOverlay
				open={editingDetails}
				onOpenChange={setEditingDetails}
				widePresentation="inline"
				labelledBy={`meal-details-${meal.id}-title`}
				title="Edit details"
				returnFocusRef={menuTriggerRef}
			>
				{({ inSheet, close }) =>
					inSheet ? (
						<MealDetailsForm
							key={detailsOpens}
							meal={meal}
							inSheet
							onDone={close}
							onSubmitMove={
								onSubmitMealDetailsMove
									? (formData) =>
											onSubmitMealDetailsMove(
												meal,
												mealToastName ?? 'the Meal',
												formData,
											)
									: undefined
							}
						/>
					) : (
						// Opened in place, it keeps a sideways drag from stepping the day.
						<div
							data-no-day-swipe=""
							className="border-border/50 bg-background mt-1 rounded-md border p-3 print:hidden"
						>
							<MealDetailsForm
								key={detailsOpens}
								meal={meal}
								onDone={close}
								onSubmitMove={
									onSubmitMealDetailsMove
										? (formData) =>
												onSubmitMealDetailsMove(
													meal,
													mealToastName ?? 'the Meal',
													formData,
												)
										: undefined
								}
							/>
						</div>
					)
				}
			</ResponsiveOverlay>

			<ResponsiveOverlay
				open={movingToDay}
				onOpenChange={(nextOpen) => {
					if (!nextOpen) setMovingToDay(false)
				}}
				anchor={<span aria-hidden="true" className="block size-0" />}
				anchorClassName={cn(
					'pointer-events-none absolute right-0',
					day ? 'top-11' : 'top-7',
				)}
				align="end"
				popoverClassName="w-80 p-4"
				popoverAriaLabelledBy={`meal-move-${meal.id}-title`}
				labelledBy={`meal-move-${meal.id}-title`}
				title="Move to…"
				description={mealActionName}
				returnFocusRef={menuTriggerRef}
			>
				{({ inSheet }) => (
					<div className="space-y-4">
						{!inSheet ? (
							<div className="space-y-0.5">
								<h3
									id={`meal-move-${meal.id}-title`}
									className="font-serif text-lg leading-tight"
								>
									Move to…
								</h3>
								<p className="text-muted-foreground text-sm">
									{mealActionName}
								</p>
							</div>
						) : null}
						{moveDays.length > 0 ? (
							<div>
								<p
									id={`meal-move-${meal.id}-day-label`}
									className="text-muted-foreground text-label mb-1.5 font-semibold"
								>
									Day
								</p>
								<div
									role="group"
									aria-labelledby={`meal-move-${meal.id}-day-label`}
									className="flex flex-wrap gap-2"
								>
									{moveDays.map((dayOption) => (
										<Chip
											key={dayOption.dateStr}
											pressed={dayOption.isCurrent}
											tone={dayOption.isCurrent ? 'tint' : undefined}
											disabled={dayOption.isCurrent}
											aria-current={dayOption.isCurrent ? 'date' : undefined}
											className={
												dayOption.isCurrent ? 'disabled:opacity-100' : undefined
											}
											aria-label={
												[
													dayOption.label,
													dayOption.isCurrent ? 'current day' : null,
													dayOption.hasMeals ? 'has Meals' : null,
												]
													.filter(Boolean)
													.join(', ')
											}
											onClick={() => {
												haptic('selection')
												moveToDate(dayOption.dateStr)
											}}
										>
											<span>{dayOption.label}</span>
											{dayOption.hasMeals ? (
												<span
													aria-hidden="true"
													data-meal-dot=""
													className="bg-primary size-[5px] shrink-0 rounded-full"
												/>
											) : null}
										</Chip>
									))}
								</div>
							</div>
						) : null}

						<form
							onSubmit={(event) => {
								event.preventDefault()
								moveToDate(moveOtherDate)
							}}
							className="space-y-2"
						>
							<Label htmlFor={`move-date-${meal.id}`} className="block">
								Date
							</Label>
							<div className={inSheet ? 'space-y-3' : 'flex gap-2'}>
								<Input
									id={`move-date-${meal.id}`}
									type="date"
									required
									value={moveOtherDate}
									onChange={(event) => setMoveOtherDate(event.target.value)}
									className={inSheet ? 'w-full' : 'min-w-0 flex-1'}
								/>
								<Button
									type="submit"
									className={inSheet ? 'w-full' : undefined}
									disabled={isMealMoveNoOp(meal.dateStr, moveOtherDate)}
								>
									Move
								</Button>
							</div>
						</form>
					</div>
				)}
			</ResponsiveOverlay>

			{photo ? (
				// Decorative: the dish names beside it say what it is.
				<Img
					src={`/resources/images?objectKey=${encodeURIComponent(photo)}`}
					alt=""
					draggable={false}
					className="mt-1 mb-1 h-[152px] w-full rounded-md object-cover select-none [-webkit-touch-callout:none]"
					{...IMG_SIZES.hero}
				/>
			) : null}

			{isText ? (
				// Text-only Meal: its own completed state, no Recipe items, and
				// nothing for Shopping.
				day ? (
					<div className="flex items-center gap-1">
						<p
							className={cn(
								// Typed, not a Recipe: muted, at the running weight.
								'text-dish text-muted-foreground min-w-0 flex-1 py-1.5 wrap-anywhere',
								isComplete && 'text-faint line-through',
							)}
						>
							{meal.genericText}
						</p>
						{cookedCircle}
						{controlsRowKey === 'text' ? dayControls : null}
					</div>
				) : (
					<div className="flex items-center gap-2">
						{cookedCircle}
						<p
							className={cn(
								'text-dish text-muted-foreground flex min-w-0 flex-1 md:block',
								isComplete &&
									'text-faint [[data-tinted]_&]:text-muted-foreground line-through',
							)}
						>
							{meal.genericText}
						</p>
						<div className={AGENDA_CONTROLS}>
							{controlsRowKey === 'text' ? agendaControls : null}
						</div>
					</div>
				)
			) : (
				<div className="space-y-0">
					{rows.map((row, index) => {
						// The Recipe or note showing just before this one, skipping
						// rows deleted with Undo still waiting. A line goes between two
						// that show, never under a heading or above the first.
						let before: MealRow | undefined
						for (let i = index - 1; i >= 0 && !before; i--) {
							const candidate = rows[i]!
							if (candidate.kind === 'recipe' && hidden.has(candidate.item.id))
								continue
							before = candidate
						}
						const insetLine =
							!day &&
							row.kind !== 'heading' &&
							before != null &&
							before.kind !== 'heading'
						return (
							<RowCollapse
								key={row.key}
								hidden={row.kind === 'recipe' && hidden.has(row.item.id)}
								entering={row.kind === 'recipe' && entering.has(row.item.id)}
								className={cn(
									row.kind === 'heading'
										? index > 0 && 'mt-3'
										: index > 0 &&
												rows[index - 1]!.kind !== 'heading' &&
												// On a phone's day a little air between dishes keeps
												// each scale field's tap area clear of the next one's.
												(day ? 'mt-2' : 'mt-1 pt-1'),
									// Inset from the cooked toggle, so it reads as inside the
									// Meal next to the full-width line between Meals.
									insetLine &&
										"before:border-border/60 relative before:absolute before:top-0 before:right-0 before:left-8 before:border-t before:content-['']",
								)}
							>
								{row.kind === 'heading' ? (
									<h5
										className={cn(
											'text-muted-foreground text-label font-semibold',
											day ? 'pt-1' : 'pl-8',
										)}
									>
										{row.name}
									</h5>
								) : row.kind === 'recipe' ? (
									<ItemRow
										item={row.item}
										layout={layout}
										withPhoto={photo != null}
										mealId={meal.id}
										// The last Recipe goes with its Meal: Delete in its menu.
										showRemove={
											visibleItemCount > 1 || meal.noteItems.length > 0
										}
										controls={
											!day && row.key === controlsRowKey
												? agendaControls
												: undefined
										}
										dayControls={
											day && row.key === controlsRowKey
												? dayControls
												: undefined
										}
										onRemove={day ? undefined : focusDotsAfterRemove}
									/>
								) : (
									<NoteRow note={row.note} />
								)}
							</RowCollapse>
						)
					})}

					{/* Add another Recipe to this Meal from its +. In the agenda the
					    picker opens under the Meal's dishes and has its own Cancel; on
					    a phone it is a sheet. */}
					<ResponsiveOverlay
						open={addingRecipe}
						onOpenChange={(open) => {
							if (open) setAddingRecipe(true)
							else closeRecipePicker()
						}}
						widePresentation="inline"
						labelledBy={`meal-add-recipe-${meal.id}-title`}
						title="Add a Recipe"
					>
						{({ inSheet }) =>
							inSheet ? (
								renderRecipePicker(true)
							) : (
								<div
									ref={recipePanelRef}
									data-no-day-swipe=""
									className="bg-card animate-fade-up-reveal shadow-warm-lg mt-2 rounded-lg border p-3 print:hidden"
								>
									{renderRecipePicker(false)}
								</div>
							)
						}
					</ResponsiveOverlay>
				</div>
			)}
		</div>
	)
}
