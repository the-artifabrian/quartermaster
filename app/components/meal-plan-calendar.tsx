import {
	type ReactNode,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from 'react'
import {
	useFetcher,
	useFetchers,
	useNavigate,
	useNavigation,
	useSearchParams,
} from 'react-router'
import { toast } from 'sonner'
import {
	PlanChoiceRequestState,
	type PlanChoices,
	usePlanChoices,
} from '#app/components/plan-choices.tsx'
import { useDaySwipe } from '#app/hooks/use-day-swipe.ts'
import { useHorizontalSwipe } from '#app/hooks/use-horizontal-swipe.ts'
import { usePinnedHeaderOffset } from '#app/hooks/use-pinned-header-offset.ts'
import { type PlannedMealResult } from '#app/routes/plan/plan-action.server.ts'
import {
	MEAL_TYPES,
	MEAL_TYPE_LABELS,
	type MealType,
	formatMonthDay,
	formatWeekdayName,
	isPast,
	isToday,
	serializeDate,
} from '#app/utils/date.ts'
import { formatScaleMultiplier } from '#app/utils/menu-validation.ts'
import { cn } from '#app/utils/misc.tsx'
import { pickDayHeroPhoto, stepDay } from '#app/utils/plan-day-swipe.ts'
import { haptic } from '#app/utils/shell-bridge.ts'
import { settleCommit } from '#app/utils/swipe.ts'
import {
	defaultSelectedDay,
	resolveSelectedDay,
	selectedDayFromUrl,
} from '#app/utils/plan-day-param.ts'
import { type MealLayout, type PlanMeal, MealCard } from './meal-card.tsx'
import { RowCollapse } from './ui/row-collapse.tsx'
import { useEnteringRows, useHiddenRows } from './undo-delete.tsx'
import { type PlanItemChoice, PlanItemSelector } from './recipe-selector.tsx'
import { Button } from './ui/button.tsx'
import { Chip } from './ui/chip.tsx'
import { Icon } from './ui/icon.tsx'
import { Input } from './ui/input.tsx'
import { ResponsiveOverlay } from './ui/responsive-overlay.tsx'
import { SegmentedControl, tabPanelProps } from './ui/segmented-control.tsx'
import { TitleAddButton } from './ui/title-add-button.tsx'

export type QuickPickRecipe = {
	id: string
	title: string
	totalTime: number | null
	toTry: boolean
}

type MealPlanCalendarProps = {
	weekDays: Date[]
	meals: PlanMeal[]
	/** The user's today, `yyyy-MM-dd`, from the loader (see `getRequestToday`). */
	today: string
	/** Deterministic 2–3 quick-pick Recipes shown on empty days on phone. */
	quickPickRecipes?: QuickPickRecipe[]
	/** Swiping the phone's day strip sideways turns the week. */
	onSwipeWeek?: (direction: 'previous' | 'next') => void
	/** Moves a Meal to another date and offers an Undo toast. */
	onMoveMeal?: (meal: PlanMeal, mealName: string, targetDateStr: string) => void
	/** Submits a date-changing Edit details save on the route-level fetcher. */
	onSubmitMealDetailsMove?: (
		meal: PlanMeal,
		mealName: string,
		formData: FormData,
	) => boolean
	/**
	 * Optional scrolling phone header rendered above the sticky day strip so
	 * the tab title row scrolls away on phone instead of staying pinned.
	 */
	renderScrollHeader?: (titleAction: ReactNode) => ReactNode
	/** Compact previous/next week links folded onto the mobile pinned strip edges. */
	mobileStripLeading?: ReactNode
	mobileStripTrailing?: ReactNode
	/**
	 * The page's title and week navigation, given the phone's + (Add Meal to
	 * the day showing) to place beside the title. The day is chosen in here,
	 * so the title row is rendered in here too.
	 */
	renderHeader?: (titleAction: ReactNode) => ReactNode
	/** On a phone, shown at the top of the day, under the pinned strip. */
	belowStrip?: ReactNode
}

/**
 * The side the next week's strip comes in from after a swipe (the opposite
 * of where the last one left), and the week it left. The calendar remounts
 * per week, so this outlives the strip that set it.
 */
let weekStripEntry: { side: -1 | 1; from: string } | null = null

/** A week slower than this to load brings its old strip back meanwhile. */
const WEEK_LOAD_GRACE_MS = 300

type AddMealPresentation = 'title' | 'foot' | 'empty' | 'row'

type AddMealActionData = {
	status: 'success' | 'error'
	offline?: boolean
	menuError?: string
	meal?: PlannedMealResult
}

/**
 * One add flow with three launch points: on a phone the round + beside the
 * Plan title and the Add Meal row at the foot of the day, both for the day
 * showing, and a quiet row inside each desktop agenda day. The phone's two
 * always open a sheet (a centered dialog from `sm`); the agenda's rows open
 * it in place when wide.
 */
function AddMealControl({
	date,
	choices,
	presentation,
}: {
	date: Date
	choices: PlanChoices
	presentation: AddMealPresentation
}) {
	const fetcher = useFetcher<AddMealActionData>()
	const navigate = useNavigate()
	const [open, setOpen] = useState(false)
	const [mode, setMode] = useState<'item' | 'text'>('item')
	const [label, setLabel] = useState<MealType | null>(null)
	const [text, setText] = useState('')
	const [pendingMenuId, setPendingMenuId] = useState<string | null>(null)
	const [errorMenuId, setErrorMenuId] = useState<string | null>(null)
	const [menuError, setMenuError] = useState<string | null>(null)
	const pendingMenuSubmission = pendingMenuId != null
	const menuSubmissionStarted = useRef(false)
	// Recipe quick-add closes optimistically, so its result is reported after
	// the fact; the submitted label is captured because `close()` clears it.
	const [pendingRecipeAdd, setPendingRecipeAdd] = useState(false)
	const recipeSubmissionStarted = useRef(false)
	const submittedLabel = useRef<MealType | null>(null)
	const submittedRecipeTitle = useRef('')
	const [pendingTextAdd, setPendingTextAdd] = useState(false)
	const textSubmissionStarted = useRef(false)
	const [textError, setTextError] = useState<string | null>(null)
	const dateLabel = `${formatWeekdayName(date)}, ${formatMonthDay(date)}`

	useEffect(() => {
		if (!pendingMenuId) return
		if (fetcher.state !== 'idle') {
			menuSubmissionStarted.current = true
			return
		}
		// Ignore the idle render immediately before React Router starts the
		// submission. This also keeps a previous error from winning a retry race.
		if (!menuSubmissionStarted.current) return

		const failedMenuId = pendingMenuId
		menuSubmissionStarted.current = false
		setPendingMenuId(null)
		if (fetcher.data?.status === 'success') {
			setOpen(false)
		} else {
			setErrorMenuId(failedMenuId)
			setMenuError(
				fetcher.data?.offline
					? 'You’re offline, so this Menu wasn’t added.'
					: (fetcher.data?.menuError ??
							'Could not add this Menu. Check it and try again.'),
			)
		}
	}, [fetcher.data, fetcher.state, pendingMenuId])

	useEffect(() => {
		if (!pendingRecipeAdd) return
		if (fetcher.state !== 'idle') {
			recipeSubmissionStarted.current = true
			return
		}
		if (!recipeSubmissionStarted.current) return

		recipeSubmissionStarted.current = false
		setPendingRecipeAdd(false)
		const meal = fetcher.data?.meal
		if (fetcher.data?.status !== 'success') {
			toast.error(
				fetcher.data?.offline
					? `You’re offline, so ${submittedRecipeTitle.current} wasn’t added.`
					: `Could not add ${submittedRecipeTitle.current} to Plan`,
			)
			return
		}
		// A semantic match keeps its own multiplier, so say what is planned and
		// point at that Meal rather than implying this scale was applied.
		if (meal && !meal.created) {
			const mealLabel = submittedLabel.current
			toast.info('Already planned', {
				description: `${dateLabel}${
					mealLabel ? ` ${MEAL_TYPE_LABELS[mealLabel]}` : ''
				} · ${formatScaleMultiplier(meal.scaleMultiplier)}×`,
				duration: 8000,
				action: { label: 'View', onClick: () => navigate(meal.href) },
			})
		}
	}, [dateLabel, fetcher.data, fetcher.state, navigate, pendingRecipeAdd])

	useEffect(() => {
		if (!pendingTextAdd) return
		if (fetcher.state !== 'idle') {
			textSubmissionStarted.current = true
			return
		}
		if (!textSubmissionStarted.current) return

		textSubmissionStarted.current = false
		setPendingTextAdd(false)
		if (fetcher.data?.status === 'success') {
			setTextError(null)
			setOpen(false)
		} else {
			setTextError(
				fetcher.data?.offline
					? 'You’re offline, so this Meal wasn’t added.'
					: 'Could not add this Meal. Try again.',
			)
		}
	}, [fetcher.data, fetcher.state, pendingTextAdd])

	// What the last open left behind clears on the next open, not on close,
	// so a sheet leaves showing what it showed.
	function openComposer() {
		choices.load()
		setMode('item')
		setLabel(null)
		setText('')
		setTextError(null)
		setErrorMenuId(null)
		setMenuError(null)
		setOpen(true)
	}

	function close() {
		setOpen(false)
		setPendingMenuId(null)
		menuSubmissionStarted.current = false
		setPendingTextAdd(false)
		textSubmissionStarted.current = false
	}

	function submitChoice(choice: PlanItemChoice) {
		if (choice.kind === 'menu') {
			setErrorMenuId(null)
			setMenuError(null)
			setPendingMenuId(choice.menu.id)
		} else {
			submittedLabel.current = label
			submittedRecipeTitle.current = choice.recipe.title
			recipeSubmissionStarted.current = false
			setPendingRecipeAdd(true)
		}
		void fetcher.submit(
			{
				intent: choice.kind === 'recipe' ? 'addMeal' : 'addMenu',
				date: serializeDate(date),
				...(choice.kind === 'recipe'
					? { recipeId: choice.recipe.id }
					: { menuId: choice.menu.id }),
				...(label ? { label } : {}),
			},
			{ method: 'POST' },
		)
		// Recipe quick-add is idempotent and keeps its existing optimistic close.
		// Menu planning can reject a stale/emptied Menu, so wait for its result.
		if (choice.kind === 'recipe') close()
	}

	function submitText() {
		if (!text.trim() || pendingTextAdd) return
		setTextError(null)
		textSubmissionStarted.current = false
		setPendingTextAdd(true)
		void fetcher.submit(
			{
				intent: 'addTextMeal',
				date: serializeDate(date),
				text: text.trim(),
				...(label ? { label } : {}),
			},
			{ method: 'POST' },
		)
	}

	const renderFields = (asSheet: boolean) => {
		const labelFieldset = (
			<fieldset className="mb-3">
				<legend className="text-muted-foreground text-label mb-1.5 block font-semibold">
					Label (optional)
				</legend>
				<div className={cn('flex flex-wrap', asSheet ? 'gap-1.5' : 'gap-2')}>
					{MEAL_TYPES.map((type) => (
						<Chip
							key={type}
							disabled={pendingMenuSubmission}
							onClick={() => setLabel(label === type ? null : type)}
							pressed={label === type}
						>
							{MEAL_TYPE_LABELS[type]}
						</Chip>
					))}
				</div>
			</fieldset>
		)

		const modeIdPrefix = `add-meal-${presentation}-${serializeDate(date)}`
		const modeToggle = asSheet ? (
			<div
				aria-disabled={pendingMenuSubmission || undefined}
				className={cn(
					'mb-3',
					pendingMenuSubmission && 'pointer-events-none opacity-60',
				)}
			>
				<SegmentedControl
					role="tablist"
					idPrefix={modeIdPrefix}
					aria-label="Add Meal mode"
					value={mode}
					onValueChange={(nextMode) => {
						if (pendingMenuSubmission) return
						if (nextMode === 'item') choices.load()
						setMode(nextMode)
					}}
					options={[
						{ value: 'item', label: 'Recipe / Menu' },
						{ value: 'text', label: 'Text' },
					]}
				/>
			</div>
		) : null

		const entryControls =
			mode === 'item' ? (
				<>
					{choices.state.status === 'success' ? (
						<PlanItemSelector
							recipes={choices.state.recipes}
							menus={choices.state.menus}
							metadataOptions={choices.state.metadataOptions}
							weekStart={choices.state.weekStart}
							date={date}
							onCancel={close}
							onPick={submitChoice}
							showClose={!asSheet}
							autoFocus={!asSheet}
							inSheet={asSheet}
							pendingMenuId={pendingMenuId}
							errorMenuId={errorMenuId}
							menuError={menuError}
						/>
					) : (
						<PlanChoiceRequestState
							state={choices.state.status}
							onRetry={choices.load}
							onCancel={asSheet ? undefined : close}
							subject="Recipes and Menus"
						/>
					)}
					{!asSheet ? (
						<button
							type="button"
							disabled={pendingMenuSubmission}
							onClick={() => setMode('text')}
							className="text-muted-foreground hover:text-foreground mt-0.5 -mb-3 flex min-h-11 items-center text-xs underline-offset-2 hover:underline disabled:pointer-events-none disabled:opacity-50"
						>
							Add text instead
						</button>
					) : null}
				</>
			) : (
				<div className="space-y-3">
					<div className="flex items-center gap-2">
						<Input
							autoFocus={!asSheet}
							value={text}
							disabled={pendingTextAdd}
							onChange={(event) => {
								setText(event.target.value)
								if (textError) setTextError(null)
							}}
							onKeyDown={(event) => {
								if (event.key === 'Enter') submitText()
								if (event.key === 'Escape') close()
							}}
							placeholder="Leftovers, dinner out…"
							enterKeyHint="done"
							maxLength={200}
							aria-label="Meal text"
						/>
						{/* A sheet has its own Close. */}
						{!asSheet && (
							<Button
								variant="ghost"
								size="icon"
								onClick={close}
								aria-label="Close add Meal"
							>
								<Icon name="cross-1" size="sm" />
							</Button>
						)}
					</div>
					{textError ? (
						<p role="alert" className="text-foreground-destructive text-sm">
							{textError}
						</p>
					) : null}
					<div
						className={cn(
							'flex items-center justify-between gap-3',
							// A sheet's primary action is full width at the bottom.
							asSheet && 'flex-col items-stretch',
						)}
					>
						{!asSheet ? (
							<button
								type="button"
								disabled={pendingTextAdd}
								onClick={() => {
									choices.load()
									setMode('item')
								}}
								className="text-muted-foreground hover:text-foreground -my-3.5 flex min-h-11 items-center text-xs underline-offset-2 hover:underline disabled:opacity-50"
							>
								Pick a Recipe or Menu instead
							</button>
						) : null}
						<Button
							size={asSheet ? 'default' : 'sm'}
							className={cn(asSheet && 'w-full')}
							onClick={submitText}
							disabled={!text.trim() || pendingTextAdd}
						>
							{pendingTextAdd ? 'Adding…' : 'Add'}
						</Button>
					</div>
				</div>
			)

		// On a phone sheet, surface the Recipe / Menu vs Text toggle at the top
		// so Text entries are one tap with no scrolling. In item mode keep
		// search and results right below, with optional Label chips tucked under.
		return asSheet && mode === 'item' ? (
			<>
				{modeToggle}
				<div {...tabPanelProps(modeIdPrefix, 'item')}>
					{entryControls}
					<div className="border-border/50 mt-2 border-t pt-2.5 [&>fieldset]:mb-0">
						{labelFieldset}
					</div>
				</div>
			</>
		) : asSheet ? (
			<>
				{modeToggle}
				<div {...tabPanelProps(modeIdPrefix, 'text')}>
					{labelFieldset}
					{entryControls}
				</div>
			</>
		) : (
			<>
				{labelFieldset}
				{entryControls}
			</>
		)
	}

	const trigger =
		presentation === 'title' ? (
			<TitleAddButton
				onClick={openComposer}
				aria-label={`Add Meal to ${dateLabel}`}
			/>
		) : presentation === 'empty' ? (
			<Button type="button" onClick={openComposer} className="w-full">
				<Icon name="plus" size="sm" />
				Add Meal
			</Button>
		) : presentation === 'foot' ? (
			// Its name is what it shows, so Voice Control taps it by "Add Meal";
			// the day heading above names the day.
			<button
				type="button"
				onClick={openComposer}
				className="text-primary hover:text-primary/75 border-border flex min-h-11 w-full items-center gap-2 border-t text-[15px] font-semibold transition-colors"
			>
				<Icon name="plus" className="size-[18px]" />
				Add Meal
			</button>
		) : (
			// 44px tall on a touch screen, 32px with a mouse, and off paper.
			<button
				type="button"
				onClick={openComposer}
				aria-label={`Add Meal to ${dateLabel}`}
				className="text-primary hover:text-primary/75 text-label desktop:min-h-8 flex min-h-11 items-center gap-1 font-semibold transition-colors print:hidden"
			>
				<Icon name="plus" className="size-3" />
				Add Meal
			</button>
		)

	// On a phone, upright or on its side, the composer is a sheet over the day.
	// The phone day's two always open the sheet: the title row has no room
	// for the composer, and the foot row opens the same one.
	return (
		<ResponsiveOverlay
			open={open}
			onOpenChange={(nextOpen) => {
				if (!nextOpen) close()
			}}
			trigger={trigger}
			widePresentation="inline"
			alwaysSheet={
				presentation === 'title' ||
				presentation === 'foot' ||
				presentation === 'empty'
			}
			labelledBy={`add-meal-${presentation}-${serializeDate(date)}-title`}
			title="Add Meal"
			description={`${formatWeekdayName(date)} · ${formatMonthDay(date)}`}
		>
			{({ inSheet }) =>
				inSheet ? (
					renderFields(true)
				) : (
					<section
						aria-label={`Add Meal for ${dateLabel}`}
						className="border-border bg-muted/40 animate-fade-up-reveal my-2 rounded-lg border p-3 print:hidden"
					>
						{renderFields(false)}
					</section>
				)
			}
		</ResponsiveOverlay>
	)
}

function MealCards({
	meals,
	choices,
	layout,
	weekDays,
	daysWithMeals,
	today,
	onMoveMeal,
	onSubmitMealDetailsMove,
}: {
	meals: PlanMeal[]
	choices: PlanChoices
	layout: MealLayout
	weekDays: Date[]
	daysWithMeals: ReadonlySet<string>
	today: string
	onMoveMeal?: (meal: PlanMeal, mealName: string, targetDateStr: string) => void
	onSubmitMealDetailsMove?: (
		meal: PlanMeal,
		mealName: string,
		formData: FormData,
	) => boolean
}) {
	const hidden = useHiddenRows()
	const entering = useEnteringRows()
	// A Meal deleted with Undo still waiting stays here, collapsed, so Undo can
	// open it again; order and moves count only the ones showing.
	const shown = meals.filter((meal) => !hidden.has(meal.id))
	const heroPhoto = layout === 'day' ? pickDayHeroPhoto(shown, hidden) : null
	return meals.map((meal) => {
		const index = shown.indexOf(meal)
		return (
			// A deleted Meal closes its gap, and Undo opens it again.
			<RowCollapse
				key={meal.id}
				hidden={index === -1}
				entering={entering.has(meal.id)}
				data-slot="meal-group"
				// Flat Meal rows with a hairline between the ones showing; on a
				// phone's day each Meal sits under one.
				className={cn(
					layout === 'day'
						? 'border-border border-t'
						: index > 0 && 'border-border border-t md:mt-1 md:pt-1',
				)}
			>
				<MealCard
					meal={meal}
					choices={choices}
					layout={layout}
					heroPhotoKey={
						layout === 'day'
							? heroPhoto?.mealId === meal.id
								? heroPhoto.objectKey
								: null
							: undefined
					}
					canMoveUp={index > 0}
					canMoveDown={index !== -1 && index < shown.length - 1}
					weekDays={weekDays}
					daysWithMeals={daysWithMeals}
					today={today}
					onMoveMeal={onMoveMeal}
					onSubmitMealDetailsMove={onSubmitMealDetailsMove}
				/>
			</RowCollapse>
		)
	})
}

export function MealPlanCalendar({
	weekDays,
	meals,
	today: todayDate,
	quickPickRecipes = [],
	onSwipeWeek,
	onMoveMeal,
	onSubmitMealDetailsMove,
	renderScrollHeader,
	mobileStripLeading,
	mobileStripTrailing,
	renderHeader,
	belowStrip,
}: MealPlanCalendarProps) {
	const quickPickFetcher = useFetcher<AddMealActionData>()
	const lastQuickPickTitle = useRef('')
	const quickPickSubmitted = useRef(false)
	useEffect(() => {
		if (quickPickFetcher.state !== 'idle') {
			quickPickSubmitted.current = true
			return
		}
		if (!quickPickSubmitted.current) return
		quickPickSubmitted.current = false
		if (quickPickFetcher.data?.status === 'error') {
			toast.error(
				quickPickFetcher.data.offline
					? `You’re offline, so ${lastQuickPickTitle.current} wasn’t added.`
					: `Could not add ${lastQuickPickTitle.current} to Plan`,
			)
		}
	}, [quickPickFetcher.data, quickPickFetcher.state])
	// The strip follows the finger and turns the week past a quarter of its
	// width or on a flick: right for the week before, left for the week after.
	// It waits while a week is loading, so a second swipe can't go from the
	// same week again.
	const navigation = useNavigation()
	const thisWeek = weekDays[0] ? serializeDate(weekDays[0]) : ''
	const turning = useRef<number | null>(null)
	const weekSwipe = useHorizontalSwipe<HTMLDivElement>({
		enabled: Boolean(onSwipeWeek) && navigation.state === 'idle',
		getBase: () => 0,
		min: -Infinity,
		max: Infinity,
		onRelease: ({ offset, velocity }): number => {
			const width: number = weekSwipe.ref.current?.offsetWidth ?? 0
			const direction = settleCommit({ offset, velocity, width })
			if (direction === 0 || !onSwipeWeek) return 0
			haptic('selection')
			weekStripEntry = { side: direction === 1 ? -1 : 1, from: thisWeek }
			onSwipeWeek(direction === 1 ? 'previous' : 'next')
			// The strip leaves; if the next week is slow to come, the old one
			// comes back dimmed rather than leave a gap.
			turning.current = window.setTimeout(() => {
				const strip = weekSwipe.ref.current
				if (strip) strip.style.opacity = '0.5'
				weekSwipe.moveTo(0, true)
			}, WEEK_LOAD_GRACE_MS)
			return direction * width
		},
	})
	// A turn that never arrives (the load failed, or went elsewhere) puts the
	// strip back. A turn that arrives remounts the calendar first.
	const { moveTo: moveWeekStrip, ref: weekStripRef } = weekSwipe
	useEffect(() => {
		if (navigation.state !== 'idle' || turning.current === null) return
		window.clearTimeout(turning.current)
		turning.current = null
		weekStripEntry = null
		const strip = weekStripRef.current
		if (strip) strip.style.opacity = ''
		moveWeekStrip(0, true)
	}, [navigation.state, moveWeekStrip, weekStripRef])
	useEffect(
		() => () => {
			if (turning.current !== null) window.clearTimeout(turning.current)
		},
		[],
	)
	useLayoutEffect(() => {
		const entry = weekStripEntry
		weekStripEntry = null
		const strip = weekSwipe.ref.current
		// Only the week the swipe went to comes in from the side.
		if (!entry || !strip || entry.from === thisWeek) return
		const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
		strip.animate(
			still
				? [{ opacity: 0 }, { opacity: 1 }]
				: [
						{ transform: `translateX(${entry.side * 30}%)`, opacity: 0 },
						{ transform: 'none', opacity: 1 },
					],
			{ duration: 220, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' },
		)
		// Mount only: a week's calendar is keyed by its week.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [])
	const weekStartStr = weekDays[0] ? serializeDate(weekDays[0]) : undefined
	const weekSignature = useMemo(
		() =>
			[
				...new Set(
					meals.flatMap((meal) =>
						meal.items.flatMap((item) =>
							item.recipe?.id
								? [`${item.recipe.id}:${item.cooked ? 1 : 0}`]
								: [],
						),
					),
				),
			]
				.sort()
				.join(','),
		[meals],
	)
	const choices = usePlanChoices({ weekStart: weekStartStr, weekSignature })
	const [searchParams, setSearchParams] = useSearchParams()
	const targetMealId = searchParams.get('mealId')
	const urlParams = {
		weekDays,
		meals,
		mealId: targetMealId,
		day: searchParams.get('day'),
		today: todayDate,
	}
	const urlDate = selectedDayFromUrl(urlParams)
	const [selectedDate, setSelectedDate] = useState(() =>
		resolveSelectedDay(urlParams),
	)
	const search = searchParams.toString()
	const defaultDate = defaultSelectedDay(weekDays, meals, todayDate)
	// The URL picks the day: a Meal link's day, else a valid `day`. A URL with
	// neither, such as the Plan tab tapped again, goes back to the default day;
	// a link to a Meal that is gone keeps the day on screen. Only a URL change
	// (or the linked Meal moving) picks again, so adding or removing a Meal
	// never moves the selection. A layout effect, so a Plan tab tap never paints
	// the old day for a frame.
	useLayoutEffect(() => {
		if (urlDate) setSelectedDate(urlDate)
		else if (!targetMealId) setSelectedDate(defaultDate)
		// Not on `defaultDate`: a Meal added or removed must not move the day.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [search, targetMealId, urlDate])

	// A later today with the same week (data cached yesterday, then
	// revalidated) moves the default day with it, unless the URL picked a day
	// or a Meal. An earlier today (an older cached entry) never moves it. Nor
	// does a later one that arrives while the person is busy: a sheet or
	// dialog open, a navigation or a fetcher under way. Moving the day then
	// would swap out what they are working on, so the day stays and Today is
	// still marked in the strip.
	const fetchers = useFetchers()
	const busy =
		navigation.state !== 'idle' ||
		fetchers.some((fetcher) => fetcher.state !== 'idle')
	const followedToday = useRef(todayDate)
	useLayoutEffect(() => {
		if (todayDate <= followedToday.current) return
		followedToday.current = todayDate
		if (busy || document.querySelector('[role="dialog"]')) return
		if (!urlDate && !targetMealId) setSelectedDate(defaultDate)
		// Only on a new today: a Meal added or removed must not move the day.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [todayDate])

	useEffect(() => {
		if (!weekDays.some((date) => serializeDate(date) === selectedDate)) {
			setSelectedDate(defaultSelectedDay(weekDays, meals, todayDate))
		}
	}, [weekDays, meals, selectedDate, todayDate])

	function selectDay(dateStr: string) {
		// The new day starts at its heading, under the pinned strip.
		if (dateStr !== selectedDate && window.scrollY > 0) window.scrollTo(0, 0)
		setSelectedDate(dateStr)
		// The day goes in the URL so back and reload return to it. Replace, so
		// day taps add no history entries; the Meal link gives way to the day.
		const next = new URLSearchParams(searchParams)
		next.delete('mealId')
		next.set('day', dateStr)
		// The same URL again would be a revalidation, reloading the week.
		if (next.toString() === search) return
		setSearchParams(next, { replace: true, preventScrollReset: true })
	}

	// A sideways swipe on the day steps to the next day or the one before,
	// past Sunday or before Monday into the next or last week. It waits while
	// a week loads, so two swipes can't both go from the old week.
	const navigate = useNavigate()
	const daySwipe = useDaySwipe<HTMLDivElement>({
		enabled: navigation.state === 'idle',
		onStep: (step) => {
			const next = stepDay(weekDays, selectedDate, step)
			haptic('selection')
			if (!next.weekStart) return selectDay(next.day)
			if (window.scrollY > 0) window.scrollTo(0, 0)
			void navigate(`/plan?weekStart=${next.weekStart}&day=${next.day}`)
		},
	})

	// Counts and empty days leave out Meals deleted with Undo still waiting.
	const hidden = useHiddenRows()
	const shownCount = (dayMeals: PlanMeal[] | undefined) =>
		dayMeals?.filter((meal) => !hidden.has(meal.id)).length ?? 0
	const mealsByDay = new Map<string, PlanMeal[]>()
	for (const meal of meals) {
		const existing = mealsByDay.get(meal.dateStr) ?? []
		existing.push(meal)
		mealsByDay.set(meal.dateStr, existing)
	}
	const daysWithMeals = new Set<string>(
		weekDays
			.map((date) => serializeDate(date))
			.filter((dateStr) => shownCount(mealsByDay.get(dateStr)) > 0),
	)

	const selectedDay =
		weekDays.find((date) => serializeDate(date) === selectedDate) ??
		weekDays[0]!
	const selectedMeals = mealsByDay.get(selectedDate) ?? []

	const selectedIsToday = isToday(selectedDay, todayDate)

	const headerRef = useRef<HTMLDivElement>(null)
	usePinnedHeaderOffset(headerRef)

	const titleAction = (
		// Phones only, like the day it adds to; the desktop agenda has an
		// Add Meal in each day.
		<div className="md:hidden">
			<AddMealControl
				key={selectedDate}
				date={selectedDay}
				choices={choices}
				presentation="title"
			/>
		</div>
	)

	const hasMobileEdgeNav = Boolean(mobileStripLeading || mobileStripTrailing)

	return (
		<>
			{/* When provided, the phone tab title + week range scroll away above
			    the compact pinned day strip. */}
			{renderScrollHeader ? (
				<div className="md:hidden print:hidden">
					{renderScrollHeader(titleAction)}
				</div>
			) : null}

			{/* On a phone only the compact day strip (with optional < > edge
			    buttons) stays pinned under the status bar; wider, the header
			    scrolls as before. */}
			<div
				ref={headerRef}
				data-pinned-header=""
				data-plan-header=""
				className="max-md:bg-background max-md:border-border max-md:sticky max-md:top-(--safe-top) max-md:z-30 max-md:-mx-4 max-md:border-b max-md:px-4 sm:max-md:-mx-8 sm:max-md:px-8"
			>
				{renderHeader?.(renderScrollHeader ? null : titleAction)}
				<div
					className={cn(
						'py-1.5 md:hidden',
						hasMobileEdgeNav && 'flex items-center gap-0',
					)}
				>
					{mobileStripLeading ? (
						<div className="-ml-3.5 shrink-0">{mobileStripLeading}</div>
					) : null}
					<div
						ref={weekSwipe.ref}
						{...weekSwipe.handlers}
						data-slot="mobile-week-days"
						className={cn(
							'grid touch-pan-y touch-pinch-zoom grid-cols-7',
							hasMobileEdgeNav && 'min-w-0 flex-1',
						)}
					>
						{weekDays.map((date) => {
							const dateStr = serializeDate(date)
							const selected = dateStr === selectedDate
							const today = isToday(date, todayDate)
							const past = !today && isPast(date, todayDate)
							const mealCount = shownCount(mealsByDay.get(dateStr))
							return (
								<button
									key={dateStr}
									type="button"
									onClick={() => selectDay(dateStr)}
									aria-pressed={selected}
									aria-current={today ? 'date' : undefined}
									aria-label={`Show ${today ? 'Today' : formatWeekdayName(date)}, ${formatMonthDay(date)}, ${mealCount === 0 ? 'no Meals planned' : `${mealCount} ${mealCount === 1 ? 'Meal' : 'Meals'} planned`}`}
									className="group/day flex min-h-11 min-w-0 flex-col items-center gap-[5px]"
								>
									<span
										className={cn(
											'text-label font-semibold',
											today ? 'text-primary' : 'text-muted-foreground',
										)}
									>
										{formatWeekdayName(date).slice(0, 3)}
									</span>
									{/* Past days are faint, so they never sit on a fill: hover
								    turns them muted. */}
									<span
										className={cn(
											'flex size-[38px] items-center justify-center rounded-full text-[17px] font-medium tabular-nums transition-colors max-[389px]:size-8 max-[389px]:text-[15px]',
											selected
												? 'bg-primary-fill text-primary-foreground font-semibold'
												: cn(
														'group-hover/day:bg-muted',
														today
															? 'text-primary font-semibold'
															: past
																? 'text-faint group-hover/day:text-muted-foreground'
																: 'text-foreground',
													),
										)}
									>
										{date.getUTCDate()}
									</span>
									<span
										aria-hidden="true"
										className={cn(
											'size-[5px] rounded-full',
											mealCount === 0
												? 'invisible'
												: selected
													? 'bg-primary'
													: 'bg-control-edge',
										)}
									/>
								</button>
							)
						})}
					</div>
					{mobileStripTrailing ? (
						<div className="-mr-3.5 shrink-0">{mobileStripTrailing}</div>
					) : null}
				</div>
			</div>

			{/* Mobile: pick a day, then work with only that day's Meals. The
			    whole day takes the sideways swipe, its bare foot included. */}
			<div
				data-testid="mobile-plan"
				{...daySwipe}
				className="flex flex-1 touch-pan-y touch-pinch-zoom flex-col md:hidden"
			>
				{belowStrip}
				<div className="pt-5 pb-3">
					<p
						className={cn(
							'text-label font-semibold',
							selectedIsToday ? 'text-primary' : 'text-muted-foreground',
						)}
					>
						{selectedIsToday ? 'Today' : formatWeekdayName(selectedDay)}
					</p>
					<h2 className="mt-0.5 font-serif text-[31px] leading-[1.1]">
						{formatMonthDay(selectedDay)}
					</h2>
				</div>

				{shownCount(selectedMeals) > 0 ? (
					<>
						<div>
							<MealCards
								meals={selectedMeals}
								choices={choices}
								layout="day"
								weekDays={weekDays}
								daysWithMeals={daysWithMeals}
								today={todayDate}
								onMoveMeal={onMoveMeal}
								onSubmitMealDetailsMove={onSubmitMealDetailsMove}
							/>
						</div>
						<AddMealControl
							key={selectedDate}
							date={selectedDay}
							choices={choices}
							presentation="foot"
						/>
					</>
				) : (
					// Flat, warm empty state with Newsreader heading, optional quick-pick
					// chips, and a thumb-zone Add Meal button.
					<div className="border-border flex flex-1 flex-col border-t pt-6 pb-5">
						<div>
							<h3 className="font-serif text-2xl leading-tight">
								Nothing planned
							</h3>
							<p className="text-muted-foreground mt-1.5 text-sm">
								Pick a Recipe, Menu, or quick note for this day.
							</p>
							{quickPickRecipes.length > 0 ? (
								<div className="mt-4 flex flex-wrap gap-2">
									{quickPickRecipes.map((recipe) => (
										<Chip
											key={recipe.id}
											icon="plus"
											disabled={quickPickFetcher.state !== 'idle'}
											onClick={() => {
												haptic('selection')
												lastQuickPickTitle.current = recipe.title
												quickPickSubmitted.current = false
												void quickPickFetcher.submit(
													{
														intent: 'addMeal',
														date: selectedDate,
														recipeId: recipe.id,
													},
													{ method: 'POST' },
												)
											}}
										>
											{recipe.title}
										</Chip>
									))}
								</div>
							) : null}
						</div>
						<div className="mt-auto pt-8">
							<AddMealControl
								key={selectedDate}
								date={selectedDay}
								choices={choices}
								presentation="empty"
							/>
						</div>
					</div>
				)}
			</div>

			{/* Desktop: the whole week as one compact chronological agenda, a
			    flat row per day under a hairline. A printed page 768px or wider
			    shows it without its buttons and fields. */}
			<div data-testid="desktop-plan" className="hidden md:block">
				{weekDays.map((date) => {
					const dateStr = serializeDate(date)
					const dayMeals = mealsByDay.get(dateStr) ?? []
					return (
						<section
							key={dateStr}
							// Text on the tint takes no faint color (meal-card.tsx).
							data-tinted={isToday(date, todayDate) ? '' : undefined}
							className={cn(
								'border-border grid grid-cols-[7.5rem_1fr] border-t last:border-b',
								// Today's tint reaches 12px into the gutter on both sides, so
								// its text stays on the content edge with room on the fill;
								// the marker bar is the tint's left edge. The hairlines stay
								// in the column.
								isToday(date, todayDate) &&
									"after:bg-primary-tint before:bg-primary relative isolate before:absolute before:inset-y-0 before:-left-3 before:w-1 before:content-[''] after:absolute after:-inset-x-3 after:inset-y-0 after:-z-10 after:content-['']",
							)}
						>
							<div className={shownCount(dayMeals) > 0 ? 'py-3' : 'py-2.5'}>
								<p
									className={cn(
										'text-muted-foreground text-label font-semibold',
										isToday(date, todayDate) && 'text-primary',
									)}
								>
									{isToday(date, todayDate) ? 'Today' : formatWeekdayName(date)}
								</p>
								<p className="mt-0.5 font-serif text-lg">{date.getUTCDate()}</p>
							</div>
							<div
								// The day's Meals fill the reading column, so their controls
								// end on the same edge as the title row and the hairlines.
								className={cn(
									'min-w-0',
									shownCount(dayMeals) > 0 ? 'py-1.5' : 'py-1',
								)}
							>
								{/* An empty day shows only its Add Meal. */}
								{shownCount(dayMeals) > 0 ? (
									<div>
										<MealCards
											meals={dayMeals}
											choices={choices}
											layout="agenda"
											weekDays={weekDays}
											daysWithMeals={daysWithMeals}
											today={todayDate}
											onMoveMeal={onMoveMeal}
											onSubmitMealDetailsMove={onSubmitMealDetailsMove}
										/>
									</div>
								) : null}
								<AddMealControl
									date={date}
									choices={choices}
									presentation="row"
								/>
							</div>
						</section>
					)
				})}
			</div>
		</>
	)
}
