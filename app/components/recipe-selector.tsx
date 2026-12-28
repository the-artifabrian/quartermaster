import { Img } from 'openimg/react'
import { useRef, useState } from 'react'
import { Button } from '#app/components/ui/button.tsx'
import { Chip, ChipSelect } from '#app/components/ui/chip.tsx'
import { Icon } from '#app/components/ui/icon.tsx'
import { Input } from '#app/components/ui/input.tsx'
import { formatDuration } from '#app/utils/format-duration.ts'
import { IMG_SIZES } from '#app/utils/image-route.ts'
import { cn } from '#app/utils/misc.tsx'
import {
	filterPlanDiscoveryRecipes,
	formatLastPlannedDate,
	type PlanDiscoveryMetadataOption,
} from '#app/utils/plan-discovery.ts'
import { getRecipePlaceholder } from '#app/utils/recipe-placeholder.ts'
import { rankTitleAndRelatedMatches } from '#app/utils/recipe-search.ts'
import { PushLink } from './push-link.tsx'

export type RecipeSelectorRecipe = {
	id: string
	title: string
	totalTime: number | null
	yieldAmount: number | null
	yieldLabel: string | null
	isFavorite: boolean
	toTry?: boolean
	image: { objectKey: string } | null
	courses?: string[]
	seasons?: string[]
	ingredientNames?: string[]
	onThisWeekPlan?: boolean
	lastPlannedDate?: string | null
	sharedIngredients?: string[]
}

export type PlanSelectorMetadataOptions = {
	course: PlanDiscoveryMetadataOption[]
	season: PlanDiscoveryMetadataOption[]
}

export type PlanSelectorMenu = {
	id: string
	title: string
	recipeCount: number
	noteCount: number
	recipeTitles: string[]
}

export type PlanItemChoice =
	| { kind: 'recipe'; recipe: RecipeSelectorRecipe }
	| { kind: 'menu'; menu: PlanSelectorMenu }

type PlanItemSelectorProps = {
	recipes: RecipeSelectorRecipe[]
	menus: PlanSelectorMenu[]
	metadataOptions?: PlanSelectorMetadataOptions
	weekStart?: string
	date: Date
	excludeRecipeIds?: string[]
	onCancel: () => void
	/** The parent owns the Recipe/Menu submit; this module owns discovery. */
	onPick: (choice: PlanItemChoice) => void
	/** Off inside a sheet, which has its own Close. */
	showClose?: boolean
	/** Disabled on phone sheets so opening doesn't pop the keyboard over results. */
	autoFocus?: boolean
	/** True when rendered inside a BottomSheet; lets the list fill the sheet smoothly. */
	inSheet?: boolean
	pendingMenuId?: string | null
	errorMenuId?: string | null
	menuError?: string | null
}

type RecipeSelectorProps = {
	recipes: RecipeSelectorRecipe[]
	weekStart?: string
	date: Date
	excludeRecipeIds?: string[]
	onCancel: () => void
	onPick: (recipe: RecipeSelectorRecipe) => void
	showClose?: boolean
	autoFocus?: boolean
	inSheet?: boolean
}

/**
 * Small square recipe thumbnail: the image when one exists, otherwise the
 * deterministic warm monogram on a phone and, from 768px on a screen, a plain
 * `muted` square, as a desktop Recipes card without a photo. Print keeps the
 * monogram. Shared row language for anything that lists recipes compactly
 * (Plan selector, Menu picker, Menu form, a Menu's page).
 */
export function RecipeThumb({
	title,
	image,
	className,
}: {
	title: string
	image: { objectKey: string } | null
	className?: string
}) {
	if (image) {
		return (
			<span
				data-recipe-thumb=""
				className={cn('size-9 shrink-0 overflow-hidden rounded-md', className)}
			>
				<Img
					src={`/resources/images?objectKey=${encodeURIComponent(image.objectKey)}`}
					alt=""
					className="h-full w-full object-cover"
					{...IMG_SIZES.thumbnail}
				/>
			</span>
		)
	}
	const placeholder = getRecipePlaceholder(title)
	return (
		<span
			data-recipe-thumb=""
			className={cn(
				'wide:bg-muted wide:bg-none flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-md',
				placeholder.bgClass,
				className,
			)}
		>
			{/* Decorative: the Recipe's name is always beside it. */}
			<span
				aria-hidden="true"
				className={cn(
					'wide:opacity-0 font-serif text-sm',
					placeholder.letterColorClass,
				)}
			>
				{placeholder.letter}
			</span>
		</span>
	)
}

export function getRecipeTotalTime(recipe: {
	totalTime: number | null
}): number | null {
	return recipe.totalTime
}

export function sortRecipeMatchesAlphabetically<
	T extends { recipe: { title: string } },
>(matches: readonly T[]): T[] {
	return [...matches].sort((a, b) =>
		a.recipe.title.localeCompare(b.recipe.title, undefined, {
			sensitivity: 'base',
		}),
	)
}

/**
 * Returns at most one highest-priority factual cue for a Recipe row:
 * `Matches …` > `On this week’s Plan` > `Shares <1 ingredient>` > `Last planned …`.
 */
export function pickRecipeRowCue({
	recipe,
	matchedIngredients,
	referenceDate,
}: {
	recipe: Pick<
		RecipeSelectorRecipe,
		'onThisWeekPlan' | 'sharedIngredients' | 'lastPlannedDate'
	>
	matchedIngredients: readonly string[]
	referenceDate: string
}): string | null {
	if (matchedIngredients.length > 0) {
		return `Matches ${matchedIngredients.slice(0, 2).join(', ')}`
	}
	if (recipe.onThisWeekPlan) {
		return 'On this week’s Plan'
	}
	const firstShared = recipe.sharedIngredients?.find(Boolean)
	if (firstShared) {
		return `Shares ${firstShared}`
	}
	if (recipe.lastPlannedDate) {
		return `Last planned ${formatLastPlannedDate(recipe.lastPlannedDate, referenceDate)}`
	}
	return null
}

/**
 * Unified Plan picker for the two reusable things that can start a Meal. Saved
 * Menus stay visually distinct and can be found by their own title or by a
 * Recipe title inside them; Recipes keep favorites first and alphabetical order.
 */
export function PlanItemSelector({ ...props }: PlanItemSelectorProps) {
	return (
		<ItemSelector
			{...props}
			enableDiscoveryFilters
			placeholder="Search Recipes and Menus…"
			emptyMessage="No Recipes or Menus found"
		/>
	)
}

/** Recipe-only variant used when adding another Recipe to an existing Meal. */
export function RecipeSelector({
	recipes,
	weekStart,
	date,
	excludeRecipeIds,
	onCancel,
	onPick,
	showClose,
	autoFocus,
	inSheet,
}: RecipeSelectorProps) {
	return (
		<ItemSelector
			recipes={recipes}
			menus={[]}
			weekStart={weekStart}
			date={date}
			excludeRecipeIds={excludeRecipeIds}
			onCancel={onCancel}
			showClose={showClose}
			autoFocus={autoFocus}
			inSheet={inSheet}
			onPick={(choice) => {
				if (choice.kind === 'recipe') onPick(choice.recipe)
			}}
			placeholder="Search Recipes…"
			emptyMessage="No Recipes found"
		/>
	)
}

const discoveryChipClass =
	'shrink-0 px-2.5 desktop:min-h-8 desktop:gap-1 desktop:px-2.5'
const discoverySelectClass =
	'h-11 max-w-full min-w-0 shrink-0 px-2.5 pr-8 text-base desktop:h-8 desktop:min-h-8 desktop:px-2.5 desktop:pr-8 desktop:text-sm'

function ItemSelector({
	recipes,
	menus,
	metadataOptions,
	weekStart,
	date,
	excludeRecipeIds = [],
	onCancel,
	onPick,
	showClose = true,
	autoFocus = true,
	inSheet = false,
	pendingMenuId = null,
	errorMenuId = null,
	menuError = null,
	enableDiscoveryFilters = false,
	placeholder,
	emptyMessage,
}: PlanItemSelectorProps & {
	enableDiscoveryFilters?: boolean
	placeholder: string
	emptyMessage: string
}) {
	const [search, setSearch] = useState('')
	const [filtersOpen, setFiltersOpen] = useState(false)
	const [toTryOnly, setToTryOnly] = useState(false)
	const [maxTime, setMaxTime] = useState<number | null>(null)
	const [course, setCourse] = useState<string | null>(null)
	const [season, setSeason] = useState<string | null>(null)
	const filterToggleRef = useRef<HTMLButtonElement>(null)
	const searchInputRef = useRef<HTMLInputElement>(null)
	const isPendingMenu = pendingMenuId != null

	const activeFilterCount =
		(toTryOnly ? 1 : 0) +
		(maxTime !== null ? 1 : 0) +
		(course !== null ? 1 : 0) +
		(season !== null ? 1 : 0)
	const hasActiveDiscoveryFilter = activeFilterCount > 0
	const filteredMatches = filterPlanDiscoveryRecipes(
		recipes,
		{
			search,
			toTryOnly,
			course,
			season,
			maxTime,
		},
		{ excludeRecipeIds },
	)
	const filteredMenus = hasActiveDiscoveryFilter
		? []
		: rankTitleAndRelatedMatches(
				menus.map((menu) => ({ ...menu, relatedTitles: menu.recipeTitles })),
				search,
			)
	const isSearching = search.trim().length > 0
	const isFlatList = isSearching || hasActiveDiscoveryFilter
	const menusHiddenByFilters =
		enableDiscoveryFilters && hasActiveDiscoveryFilter && menus.length > 0
	const errorMenuVisible =
		errorMenuId != null && filteredMenus.some((menu) => menu.id === errorMenuId)

	// Partition into favorites first, then the rest, sorted alphabetically when
	// not searching.
	const favorites = isFlatList
		? []
		: sortRecipeMatchesAlphabetically(
				filteredMatches.filter((match) => match.recipe.isFavorite),
			)
	const rest = isFlatList
		? isSearching
			? filteredMatches
			: sortRecipeMatchesAlphabetically(filteredMatches)
		: sortRecipeMatchesAlphabetically(
				filteredMatches.filter((match) => !match.recipe.isFavorite),
			)
	const hasAnyChoice =
		filteredMenus.length > 0 || favorites.length > 0 || rest.length > 0
	const hasMenus = filteredMenus.length > 0
	const menuChoices = hasMenus ? (
		<>
			<PickerGroupLabel>Menus</PickerGroupLabel>
			{filteredMenus.map((menu) => (
				<MenuOption
					key={menu.id}
					menu={menu}
					disabled={isPendingMenu}
					pending={pendingMenuId === menu.id}
					error={errorMenuId === menu.id ? menuError : null}
					onPick={(pickedMenu) => onPick({ kind: 'menu', menu: pickedMenu })}
				/>
			))}
		</>
	) : null

	const courseOptions = metadataOptions?.course ?? []
	const seasonOptions = metadataOptions?.season ?? []
	const activeFilterSummary = [
		toTryOnly ? 'To try' : null,
		maxTime === 30 ? '30 min or less' : null,
		course
			? (courseOptions.find((option) => option.nameKey === course)?.name ??
				course)
			: null,
		season
			? (seasonOptions.find((option) => option.nameKey === season)?.name ??
				season)
			: null,
	].filter((label): label is string => label !== null)
	const clearFilters = () => {
		setSearch('')
		setToTryOnly(false)
		setMaxTime(null)
		setCourse(null)
		setSeason(null)
		filterToggleRef.current?.focus()
	}
	const referenceDate = weekStart ?? date.toISOString().slice(0, 10)

	return (
		<div className="space-y-2">
			<div className="flex items-center gap-2">
				<div className="relative min-w-0 flex-1">
					<Input
						ref={searchInputRef}
						type="search"
						placeholder={placeholder}
						aria-label={placeholder.replace(/\.+$|…$/, '')}
						inputMode="search"
						enterKeyHint="search"
						value={search}
						onChange={(e) => setSearch(e.target.value)}
						autoFocus={autoFocus}
						disabled={isPendingMenu}
						className={cn(
							'[&::-webkit-search-cancel-button]:hidden',
							search.length > 0 && 'pr-11',
						)}
					/>
					{search.length > 0 ? (
						<button
							type="button"
							disabled={isPendingMenu}
							aria-label="Clear search"
							onClick={() => {
								setSearch('')
								searchInputRef.current?.focus()
							}}
							className="text-muted-foreground hover:text-foreground absolute top-0 right-0 flex size-11 items-center justify-center rounded-md transition-colors disabled:pointer-events-none disabled:opacity-50"
						>
							<Icon name="cross-1" className="size-3.5" />
						</button>
					) : null}
				</div>
				{enableDiscoveryFilters ? (
					<button
						ref={filterToggleRef}
						type="button"
						disabled={isPendingMenu}
						onClick={() => setFiltersOpen((open) => !open)}
						aria-expanded={filtersOpen}
						aria-label={
							activeFilterCount > 0
								? `Toggle filters (${activeFilterCount} active)`
								: 'Toggle filters'
						}
						className={cn(
							'focus-visible:border-primary focus-visible:ring-ring/20 relative flex size-11 shrink-0 items-center justify-center rounded-md border transition-colors focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-hidden disabled:pointer-events-none disabled:opacity-50',
							filtersOpen || activeFilterCount > 0
								? 'border-primary/30 bg-primary-tint text-primary'
								: 'border-input bg-background text-muted-foreground hover:text-foreground',
						)}
					>
						<Icon name="mixer-horizontal" size="sm" />
						{activeFilterCount > 0 ? (
							<span
								aria-hidden="true"
								className="bg-primary-fill text-primary-foreground absolute -top-1 -right-1 flex size-4 items-center justify-center rounded-full text-[10px] font-bold"
							>
								{activeFilterCount}
							</span>
						) : null}
					</button>
				) : null}
				{showClose && (
					<Button
						variant="ghost"
						size="icon"
						onClick={onCancel}
						aria-label="Close picker"
					>
						<Icon name="cross-1" size="sm" />
					</Button>
				)}
			</div>
			{enableDiscoveryFilters && filtersOpen ? (
				<div
					data-plan-discovery-filters=""
					onFocus={(e) => {
						if (e.target.matches(':focus-visible')) {
							e.target.scrollIntoView({
								block: 'nearest',
								inline: 'nearest',
							})
						}
					}}
					className="flex flex-wrap items-center gap-1.5 py-0.5"
				>
					<Chip
						pressed={toTryOnly}
						tone="tint"
						disabled={isPendingMenu}
						icon={toTryOnly ? 'bookmark-filled' : 'bookmark'}
						onClick={() => setToTryOnly((prev) => !prev)}
						className={discoveryChipClass}
					>
						To try
					</Chip>
					<Chip
						pressed={maxTime === 30}
						tone="tint"
						disabled={isPendingMenu}
						onClick={() => setMaxTime((prev) => (prev === 30 ? null : 30))}
						className={discoveryChipClass}
					>
						30 min or less
					</Chip>
					{courseOptions.length > 0 ? (
						<ChipSelect
							aria-label="Filter by course"
							value={course ?? ''}
							active={Boolean(course)}
							tone="tint"
							disabled={isPendingMenu}
							onChange={(e) => setCourse(e.target.value || null)}
							className={discoverySelectClass}
						>
							<option value="">Course</option>
							{courseOptions.map((option) => (
								<option key={option.nameKey} value={option.nameKey}>
									{option.name}
								</option>
							))}
						</ChipSelect>
					) : null}
					{seasonOptions.length > 0 ? (
						<ChipSelect
							aria-label="Filter by season"
							value={season ?? ''}
							active={Boolean(season)}
							tone="tint"
							disabled={isPendingMenu}
							onChange={(e) => setSeason(e.target.value || null)}
							className={discoverySelectClass}
						>
							<option value="">Season</option>
							{seasonOptions.map((option) => (
								<option key={option.nameKey} value={option.nameKey}>
									{option.name}
								</option>
							))}
						</ChipSelect>
					) : null}
					{activeFilterCount > 0 ? (
						<button
							type="button"
							disabled={isPendingMenu}
							onClick={clearFilters}
							className="text-muted-foreground hover:text-foreground desktop:min-h-8 flex min-h-11 min-w-11 shrink-0 items-center justify-center px-2 text-sm font-medium underline-offset-2 hover:underline disabled:pointer-events-none disabled:opacity-50"
						>
							Clear
						</button>
					) : null}
				</div>
			) : enableDiscoveryFilters && activeFilterSummary.length > 0 ? (
				<div
					data-plan-discovery-summary=""
					role="group"
					aria-label="Active filters"
					className="text-muted-foreground flex items-center justify-between gap-2 text-xs"
				>
					<button
						type="button"
						disabled={isPendingMenu}
						onClick={() => setFiltersOpen(true)}
						className="hover:text-foreground desktop:min-h-8 flex min-h-11 min-w-0 flex-1 items-center text-left underline-offset-2 hover:underline disabled:pointer-events-none disabled:opacity-50"
					>
						<span className="truncate">{activeFilterSummary.join(' · ')}</span>
					</button>
					<button
						type="button"
						disabled={isPendingMenu}
						onClick={clearFilters}
						className="text-foreground desktop:min-h-8 flex min-h-11 min-w-11 shrink-0 items-center justify-center px-2 text-sm font-medium underline-offset-2 hover:underline disabled:pointer-events-none disabled:opacity-50"
					>
						Clear
					</button>
				</div>
			) : null}
			{menuError && !errorMenuVisible ? (
				<p role="alert" className="text-foreground-destructive text-sm">
					{menuError}
				</p>
			) : null}
			{menusHiddenByFilters ? (
				<p className="text-muted-foreground text-xs">
					Menus hidden while filtering
				</p>
			) : null}
			<div
				// Rows keep their hover padding; their thumbnails line up with the
				// search field above. Inside a BottomSheet the sheet body scrolls
				// directly instead of nesting a 300px scrollbox.
				className={cn(
					'-mx-2 space-y-0.5',
					!inSheet && 'max-h-[300px] scrollbar-thin overflow-y-auto',
				)}
			>
				{!hasAnyChoice ? (
					<div className="py-4 text-center">
						{hasActiveDiscoveryFilter ? (
							<>
								<p className="text-muted-foreground text-sm">
									No Recipes match these filters
								</p>
								<Button
									type="button"
									variant="outline"
									size="sm"
									className="mt-2"
									onClick={clearFilters}
								>
									Clear filters
								</Button>
							</>
						) : (
							<>
								<p className="text-muted-foreground text-sm">{emptyMessage}</p>
								<PushLink
									to="/recipes/new"
									className="text-primary mt-1 inline-block text-sm hover:underline"
								>
									New Recipe
								</PushLink>
							</>
						)}
					</div>
				) : (
					<>
						{!isSearching ? menuChoices : null}
						{favorites.length > 0 && (
							<>
								{(hasMenus || rest.length > 0) && (
									<PickerGroupLabel>Favorites</PickerGroupLabel>
								)}
								{favorites.map(({ recipe, matchedIngredients }) => (
									<RecipeOption
										key={recipe.id}
										recipe={recipe}
										disabled={isPendingMenu}
										matchedIngredients={matchedIngredients}
										referenceDate={referenceDate}
										onPick={(pickedRecipe) =>
											onPick({ kind: 'recipe', recipe: pickedRecipe })
										}
									/>
								))}
							</>
						)}
						{rest.length > 0 && (
							<>
								{(hasMenus || favorites.length > 0) && (
									<PickerGroupLabel>
										{isFlatList ? 'Recipes' : 'All Recipes'}
									</PickerGroupLabel>
								)}
								{rest.map(({ recipe, matchedIngredients }) => (
									<RecipeOption
										key={recipe.id}
										recipe={recipe}
										disabled={isPendingMenu}
										matchedIngredients={matchedIngredients}
										referenceDate={referenceDate}
										onPick={(pickedRecipe) =>
											onPick({ kind: 'recipe', recipe: pickedRecipe })
										}
									/>
								))}
							</>
						)}
						{isSearching ? menuChoices : null}
					</>
				)}
			</div>
		</div>
	)
}

function PickerGroupLabel({ children }: { children: React.ReactNode }) {
	return (
		<p className="text-muted-foreground text-label px-2 pt-2 pb-0.5 font-semibold first:pt-1">
			{children}
		</p>
	)
}

function MenuOption({
	menu,
	disabled = false,
	pending = false,
	error = null,
	onPick,
}: {
	menu: PlanSelectorMenu
	disabled?: boolean
	pending?: boolean
	error?: string | null
	onPick: (menu: PlanSelectorMenu) => void
}) {
	const recipeSummary = `${menu.recipeCount} ${menu.recipeCount === 1 ? 'Recipe' : 'Recipes'}`
	const noteSummary = `${menu.noteCount} ${menu.noteCount === 1 ? 'note' : 'notes'}`
	const summary = [
		menu.recipeCount > 0 ? recipeSummary : null,
		menu.noteCount > 0 ? noteSummary : null,
	]
		.filter(Boolean)
		.join(' · ')

	return (
		<div>
			<button
				type="button"
				disabled={disabled}
				aria-busy={pending || undefined}
				onClick={() => onPick(menu)}
				className={cn(
					'hover:bg-muted/50 flex min-h-11 w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors disabled:pointer-events-none',
					!pending && 'disabled:opacity-70',
				)}
			>
				<span className="bg-muted/70 flex size-9 shrink-0 items-center justify-center rounded-md">
					<Icon name="rows" className="text-muted-foreground size-4" />
				</span>
				<div className="min-w-0 flex-1">
					<p className="text-list-name truncate font-medium">{menu.title}</p>
					{pending ? (
						<p role="status" className="text-muted-foreground truncate text-xs">
							Adding Menu…
						</p>
					) : (
						<p className="text-muted-foreground truncate text-xs">
							Menu · {summary}
						</p>
					)}
				</div>
			</button>
			{error ? (
				<p
					role="alert"
					className="text-foreground-destructive px-2 pb-1.5 pl-[3.375rem] text-sm"
				>
					{error}
				</p>
			) : null}
		</div>
	)
}

function RecipeOption({
	recipe,
	disabled = false,
	matchedIngredients,
	referenceDate,
	onPick,
}: {
	recipe: RecipeSelectorRecipe
	disabled?: boolean
	matchedIngredients: string[]
	referenceDate: string
	onPick: (recipe: RecipeSelectorRecipe) => void
}) {
	const totalTime = getRecipeTotalTime(recipe)
	const cue = pickRecipeRowCue({ recipe, matchedIngredients, referenceDate })

	// On a phone the photo ends the row, and a Recipe without one shows
	// none; wider, the thumbnail (or its placeholder) leads it.
	return (
		<button
			type="button"
			disabled={disabled}
			onClick={() => onPick(recipe)}
			className="hover:bg-muted/50 flex min-h-11 w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors disabled:pointer-events-none disabled:opacity-70"
		>
			<RecipeThumb
				title={recipe.title}
				image={recipe.image}
				className="max-md:hidden"
			/>
			<div className="min-w-0 flex-1">
				<div className="flex items-center justify-between gap-2">
					<p className="text-list-name min-w-0 truncate font-medium">
						{recipe.title}
						{recipe.isFavorite && (
							<>
								<Icon
									name="heart-filled"
									aria-hidden="true"
									className="text-primary ml-1.5 inline size-3"
								/>
								<span className="sr-only"> (Favorite)</span>
							</>
						)}
						{recipe.toTry && (
							<>
								<Icon
									name="bookmark-filled"
									aria-hidden="true"
									className="text-primary ml-1 inline size-3"
								/>
								<span className="sr-only"> (To try)</span>
							</>
						)}
					</p>
					<span className="inline-flex shrink-0 items-center gap-1.5">
						{totalTime != null && (
							<span className="text-muted-foreground inline-flex items-center gap-0.5 text-xs">
								<Icon name="clock" className="size-3" />
								{formatDuration(totalTime)}
							</span>
						)}
					</span>
				</div>
				{cue ? (
					<p className="text-muted-foreground truncate text-xs">{cue}</p>
				) : null}
			</div>
			{recipe.image ? (
				<RecipeThumb
					title={recipe.title}
					image={recipe.image}
					className="md:hidden"
				/>
			) : null}
		</button>
	)
}
