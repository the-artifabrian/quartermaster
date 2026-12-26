import { Img } from 'openimg/react'
import { useLayoutEffect, useRef, useState } from 'react'
import { Button } from '#app/components/ui/button.tsx'
import { Chip, chipClassName } from '#app/components/ui/chip.tsx'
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
	/** Weeknights (Mon-Thu) sort by total time; the date only drives that. */
	date: Date
	excludeRecipeIds?: string[]
	onCancel: () => void
	/** The parent owns the Recipe/Menu submit; this module owns discovery. */
	onPick: (choice: PlanItemChoice) => void
	/** Off inside a sheet, which has its own Close. */
	showClose?: boolean
}

type RecipeSelectorProps = {
	recipes: RecipeSelectorRecipe[]
	weekStart?: string
	date: Date
	excludeRecipeIds?: string[]
	onCancel: () => void
	onPick: (recipe: RecipeSelectorRecipe) => void
	showClose?: boolean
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

function sortByTime(a: RecipeSelectorRecipe, b: RecipeSelectorRecipe): number {
	const aTime = getRecipeTotalTime(a) ?? 45
	const bTime = getRecipeTotalTime(b) ?? 45
	return aTime - bTime
}

/**
 * Unified Plan picker for the two reusable things that can start a Meal. Saved
 * Menus stay visually distinct and can be found by their own title or by a
 * Recipe title inside them; Recipes retain favorite and weeknight ordering.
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
	'h-11 max-w-full min-w-0 shrink-0 px-2.5 text-base desktop:h-8 desktop:min-h-8 desktop:px-2.5 desktop:text-sm'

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
	const listRef = useRef<HTMLDivElement>(null)
	const filterToggleRef = useRef<HTMLButtonElement>(null)

	// Keep the list at the height it opened with. A narrowing search would
	// otherwise shrink the page under an open phone keyboard, and iOS Safari
	// then clamps the scroll it used to lift the input above the keyboard,
	// leaving the input hidden behind it.
	useLayoutEffect(() => {
		const list = listRef.current
		if (list) list.style.minHeight = `${list.offsetHeight}px`
	}, [])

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

	// Mon=1..Thu=4 are weeknights, so sort by total time
	const isWeeknight = date.getUTCDay() >= 1 && date.getUTCDay() <= 4
	const applySorting = (list: typeof filteredMatches) =>
		isWeeknight
			? [...list].sort((a, b) => sortByTime(a.recipe, b.recipe))
			: list

	// Partition into favorites first, then the rest
	const favorites = isFlatList
		? []
		: applySorting(filteredMatches.filter((match) => match.recipe.isFavorite))
	const rest = isFlatList
		? isSearching
			? filteredMatches
			: applySorting(filteredMatches)
		: applySorting(filteredMatches.filter((match) => !match.recipe.isFavorite))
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
					onPick={(pickedMenu) => onPick({ kind: 'menu', menu: pickedMenu })}
				/>
			))}
		</>
	) : null

	const courseOptions = metadataOptions?.course ?? []
	const seasonOptions = metadataOptions?.season ?? []
	const activeFilterSummary = [
		toTryOnly ? 'To try' : null,
		maxTime === 30 ? '≤ 30 min' : null,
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
				<Input
					placeholder={placeholder}
					aria-label={placeholder.replace(/\.+$|…$/, '')}
					inputMode="search"
					enterKeyHint="search"
					value={search}
					onChange={(e) => setSearch(e.target.value)}
					autoFocus
				/>
				{enableDiscoveryFilters ? (
					<button
						ref={filterToggleRef}
						type="button"
						onClick={() => setFiltersOpen((open) => !open)}
						aria-expanded={filtersOpen}
						aria-label={
							activeFilterCount > 0
								? `Toggle filters (${activeFilterCount} active)`
								: 'Toggle filters'
						}
						className={cn(
							'focus-visible:border-primary focus-visible:ring-ring/20 relative flex size-11 shrink-0 items-center justify-center rounded-md border transition-colors focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-hidden',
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
						icon={toTryOnly ? 'bookmark-filled' : 'bookmark'}
						onClick={() => setToTryOnly((prev) => !prev)}
						className={discoveryChipClass}
					>
						To try
					</Chip>
					<Chip
						pressed={maxTime === 30}
						tone="tint"
						onClick={() => setMaxTime((prev) => (prev === 30 ? null : 30))}
						className={discoveryChipClass}
					>
						≤ 30 min
					</Chip>
					{courseOptions.length > 0 ? (
						<select
							aria-label="Filter by course"
							value={course ?? ''}
							onChange={(e) => setCourse(e.target.value || null)}
							className={cn(
								chipClassName(Boolean(course), 'tint'),
								discoverySelectClass,
							)}
						>
							<option value="">Course</option>
							{courseOptions.map((option) => (
								<option key={option.nameKey} value={option.nameKey}>
									{option.name}
								</option>
							))}
						</select>
					) : null}
					{seasonOptions.length > 0 ? (
						<select
							aria-label="Filter by season"
							value={season ?? ''}
							onChange={(e) => setSeason(e.target.value || null)}
							className={cn(
								chipClassName(Boolean(season), 'tint'),
								discoverySelectClass,
							)}
						>
							<option value="">Season</option>
							{seasonOptions.map((option) => (
								<option key={option.nameKey} value={option.nameKey}>
									{option.name}
								</option>
							))}
						</select>
					) : null}
					{activeFilterCount > 0 ? (
						<button
							type="button"
							onClick={clearFilters}
							className="text-muted-foreground hover:text-foreground desktop:min-h-8 flex min-h-11 min-w-11 shrink-0 items-center justify-center px-2 text-sm font-medium underline-offset-2 hover:underline"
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
					<span className="min-w-0 truncate">
						{activeFilterSummary.join(' · ')}
					</span>
					<button
						type="button"
						onClick={clearFilters}
						className="text-foreground desktop:min-h-8 flex min-h-11 min-w-11 shrink-0 items-center justify-center px-2 text-sm font-medium underline-offset-2 hover:underline"
					>
						Clear
					</button>
				</div>
			) : null}
			<div
				ref={listRef}
				// Rows keep their hover padding; their thumbnails line up with the
				// search field above.
				className="-mx-2 max-h-[300px] scrollbar-thin space-y-0.5 overflow-y-auto"
			>
				{!hasAnyChoice ? (
					<div className="py-4 text-center">
						<p className="text-muted-foreground text-sm">{emptyMessage}</p>
						<PushLink
							to="/recipes/new"
							className="text-primary mt-1 inline-block text-sm hover:underline"
						>
							New Recipe
						</PushLink>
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
	onPick,
}: {
	menu: PlanSelectorMenu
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
		<button
			type="button"
			onClick={() => onPick(menu)}
			className="hover:bg-muted/50 flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors"
		>
			<span className="bg-muted/70 flex size-9 shrink-0 items-center justify-center rounded-md">
				<Icon name="rows" className="text-muted-foreground size-4" />
			</span>
			<div className="min-w-0 flex-1">
				<p className="truncate text-sm font-medium">{menu.title}</p>
				<p className="text-muted-foreground truncate text-xs">
					Menu · {summary}
				</p>
			</div>
		</button>
	)
}

function RecipeOption({
	recipe,
	matchedIngredients,
	referenceDate,
	onPick,
}: {
	recipe: RecipeSelectorRecipe
	matchedIngredients: string[]
	referenceDate: string
	onPick: (recipe: RecipeSelectorRecipe) => void
}) {
	const totalTime = getRecipeTotalTime(recipe)
	const cues: string[] = []
	if (matchedIngredients.length > 0) {
		cues.push(`Matches ${matchedIngredients.slice(0, 2).join(', ')}`)
	}
	if (recipe.onThisWeekPlan) {
		cues.push('On this week’s Plan')
	} else if (recipe.lastPlannedDate) {
		cues.push(
			`Last planned ${formatLastPlannedDate(recipe.lastPlannedDate, referenceDate)}`,
		)
	}
	if (!recipe.onThisWeekPlan && recipe.sharedIngredients?.length) {
		cues.push(`Shares ${recipe.sharedIngredients.slice(0, 2).join(', ')}`)
	}

	// On a phone the photo ends the row, and a Recipe without one shows
	// none; wider, the thumbnail (or its placeholder) leads it.
	return (
		<button
			type="button"
			onClick={() => onPick(recipe)}
			className="hover:bg-muted/50 flex min-h-11 w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors"
		>
			<RecipeThumb
				title={recipe.title}
				image={recipe.image}
				className="max-md:hidden"
			/>
			<div className="min-w-0 flex-1">
				<div className="flex items-center justify-between gap-2">
					<p className="min-w-0 truncate text-sm font-medium">
						{recipe.isFavorite && (
							<Icon
								name="heart-filled"
								className="text-primary mr-1 inline size-3"
							/>
						)}
						{recipe.toTry && (
							<>
								<Icon
									name="bookmark-filled"
									aria-hidden="true"
									className="text-primary mr-1 inline size-3"
								/>
								<span className="sr-only">To try </span>
							</>
						)}
						{recipe.title}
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
				{cues.length > 0 ? (
					<p className="text-muted-foreground truncate text-xs">
						{cues.join(' · ')}
					</p>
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
