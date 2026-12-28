import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigationType, useSearchParams } from 'react-router'
import { LibrarySwitch, LibraryTitle } from '#app/components/library-switch.tsx'
import { RecipeCard, RecipeCardGrid } from '#app/components/recipe-card.tsx'
import { Button } from '#app/components/ui/button.tsx'
import { Chip, ChipSelect, chipClassName } from '#app/components/ui/chip.tsx'
import {
	DropdownMenu,
	DropdownMenuCheckboxItem,
	DropdownMenuContent,
	DropdownMenuLabel,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from '#app/components/ui/dropdown-menu.tsx'
import { Icon } from '#app/components/ui/icon.tsx'
import { Input } from '#app/components/ui/input.tsx'
import {
	TabTitle,
	TitleAddButton,
	TitleRow,
} from '#app/components/ui/title-add-button.tsx'
import { usePinnedHeaderOffset } from '#app/hooks/use-pinned-header-offset.ts'
import { prisma } from '#app/utils/db.server.ts'
import { formatDuration } from '#app/utils/format-duration.ts'
import { requireUserWithHousehold } from '#app/utils/household.server.ts'
import { cn } from '#app/utils/misc.tsx'
import {
	RECIPE_METADATA_DIMENSIONS,
	RECIPE_METADATA_LABELS,
	recipeMetadataNameKey,
	type RecipeMetadataDimension,
} from '#app/utils/recipe-metadata.ts'
import { recipeMetadataFilterWhere } from '#app/utils/recipe-search.server.ts'
import { rankRecipeSearchMatches } from '#app/utils/recipe-search.ts'
import { staleWhileRevalidate } from '#app/utils/loader-cache.ts'
import { useStaleRevalidate } from '#app/hooks/use-stale-revalidate.ts'
import { type Route } from './+types/index.ts'
import { PushLink } from '#app/components/push-link.tsx'

export const meta: Route.MetaFunction = () => {
	return [{ title: 'Recipes | Quartermaster' }]
}

const SORT_OPTIONS = [
	{ value: 'recent', label: 'Recently updated' },
	{ value: 'alphabetical', label: 'Alphabetical' },
	{ value: 'newest', label: 'Newest first' },
] as const

type SortOption = (typeof SORT_OPTIONS)[number]['value']

export async function loader({ request }: Route.LoaderArgs) {
	const { householdId } = await requireUserWithHousehold(request)
	const url = new URL(request.url)
	// Trim so a whitespace-only query counts as "no search". Otherwise it is
	// truthy for hasFilters/UI but produces no filter terms.
	const search = url.searchParams.get('search')?.trim() ?? ''
	// Unknown values (e.g. a sort like 'most-cooked' from an old bookmark or a
	// restored URL) count as no sort.
	const rawSort = url.searchParams.get('sort')
	const explicitSort = SORT_OPTIONS.some((o) => o.value === rawSort)
		? (rawSort as SortOption)
		: null
	const sort: SortOption = explicitSort ?? 'recent'
	const quality = url.searchParams.get('quality') ?? ''
	const favoritesOnly = url.searchParams.get('favorites') === 'true'
	const toTryOnly = url.searchParams.get('toTry') === 'true'
	const rawMaxTime = url.searchParams.get('maxTime')
	const maxTime = rawMaxTime
		? Number.isNaN(+rawMaxTime)
			? null
			: Math.min(1440, Math.max(0, +rawMaxTime))
		: null
	const rawMetadataFilters = Object.fromEntries(
		RECIPE_METADATA_DIMENSIONS.map((dimension) => [
			dimension,
			url.searchParams
				.getAll(dimension)
				.slice(0, 20)
				.map(recipeMetadataNameKey)
				.filter((value) => value.length <= 50),
		]),
	) as Record<RecipeMetadataDimension, string[]>

	// Determine Prisma orderBy for simple sort options
	const orderBy = (() => {
		switch (sort) {
			case 'alphabetical':
				return { title: 'asc' as const }
			case 'newest':
				return { createdAt: 'desc' as const }
			default:
				return { updatedAt: 'desc' as const }
		}
	})()

	const [householdMetadata, totalRecipeCount] = await Promise.all([
		prisma.household.findUniqueOrThrow({
			where: { id: householdId },
			select: {
				recipeMetadataValues: {
					select: {
						id: true,
						dimension: true,
						name: true,
						nameKey: true,
					},
					orderBy: [
						{ dimension: 'asc' },
						{ sortOrder: 'asc' },
						{ name: 'asc' },
					],
				},
			},
		}),
		prisma.recipe.count({ where: { householdId } }),
	])

	const metadataOptions = householdMetadata.recipeMetadataValues
	const metadataFilters = Object.fromEntries(
		RECIPE_METADATA_DIMENSIONS.map((dimension) => {
			const available = new Set(
				metadataOptions
					.filter((option) => option.dimension === dimension)
					.map((option) => option.nameKey),
			)
			return [
				dimension,
				[...new Set(rawMetadataFilters[dimension])].filter((nameKey) =>
					available.has(nameKey),
				),
			]
		}),
	) as Record<RecipeMetadataDimension, string[]>

	const recipeWhere = {
		householdId,
		...(favoritesOnly && { isFavorite: true }),
		...(toTryOnly && { toTry: true }),
		AND: [recipeMetadataFilterWhere(metadataFilters)],
	}
	const recipeSelect = {
		id: true,
		title: true,
		description: true,
		totalTime: true,
		isFavorite: true,
		toTry: true,
		image: { select: { objectKey: true } },
		_count: {
			select: {
				ingredients: true,
				instructions: true,
			},
		},
	} as const
	const rankedRecipes = search
		? rankRecipeSearchMatches(
				await prisma.recipe.findMany({
					where: recipeWhere,
					select: {
						...recipeSelect,
						ingredients: { select: { name: true } },
					},
					orderBy,
				}),
				search,
			).map(({ ingredients: _ingredients, ...recipe }) => recipe)
		: await prisma.recipe.findMany({
				where: recipeWhere,
				select: recipeSelect,
				orderBy,
			})

	// Recipes with unknown Total are included since unknown does not mean slow.
	let filteredRecipes = maxTime
		? rankedRecipes.filter((r) => {
				if (r.totalTime == null) return true
				return r.totalTime <= maxTime
			})
		: rankedRecipes

	// Quality flags computed from main query data (no extra query needed)
	if (quality === 'flagged') {
		const titleCounts = new Map<string, string[]>()
		for (const r of filteredRecipes) {
			const lower = r.title.toLowerCase()
			const ids = titleCounts.get(lower) ?? []
			ids.push(r.id)
			titleCounts.set(lower, ids)
		}
		const duplicateIds = new Set<string>()
		for (const ids of titleCounts.values()) {
			if (ids.length > 1) {
				for (const id of ids) duplicateIds.add(id)
			}
		}
		filteredRecipes = filteredRecipes.filter(
			(r) =>
				r._count.ingredients === 0 ||
				r._count.instructions === 0 ||
				duplicateIds.has(r.id),
		)
	}

	return {
		recipes: filteredRecipes,
		search,
		quality,
		favoritesOnly,
		toTryOnly,
		maxTime,
		metadataOptions,
		metadataFilters,
		sort,
		totalRecipeCount,
		// For pages still on the previous build, whose Getting started checklist
		// reads this and shows nothing once every step is done. It can go on or
		// after 2026-12-23, once open pages have had time to update.
		onboarding: { hasRecipes: true, hasStaples: true, hasMealPlan: true },
	}
}

// Shows the last data for this URL at once on a navigation and revalidates
// behind it; see loader-cache.ts.
export async function clientLoader(args: Route.ClientLoaderArgs) {
	return staleWhileRevalidate(args)
}
clientLoader.hydrate = false as const

export function countActiveRecipeFilters({
	favoritesOnly,
	toTryOnly,
	maxTime,
	quality,
	metadataFilters,
}: {
	favoritesOnly: boolean
	toTryOnly: boolean
	maxTime: number | null
	quality: string
	metadataFilters: Record<RecipeMetadataDimension, string[]>
}) {
	return (
		(favoritesOnly ? 1 : 0) +
		(toTryOnly ? 1 : 0) +
		(maxTime ? 1 : 0) +
		(quality === 'flagged' ? 1 : 0) +
		RECIPE_METADATA_DIMENSIONS.reduce(
			(count, dimension) => count + metadataFilters[dimension].length,
			0,
		)
	)
}

export function countSecondaryRecipeFilters({
	maxTime,
	quality,
	metadataFilters,
}: {
	maxTime: number | null
	quality: string
	metadataFilters: Record<RecipeMetadataDimension, string[]>
}) {
	return (
		(maxTime ? 1 : 0) +
		(quality === 'flagged' ? 1 : 0) +
		RECIPE_METADATA_DIMENSIONS.reduce(
			(count, dimension) => count + metadataFilters[dimension].length,
			0,
		)
	)
}

export function shouldOpenSecondaryRecipeFiltersOnLoad(
	filters: Parameters<typeof countSecondaryRecipeFilters>[0],
) {
	return countSecondaryRecipeFilters(filters) > 0
}

export function shouldOpenRecipeFiltersOnLoad(
	filters: Parameters<typeof countActiveRecipeFilters>[0],
) {
	return countActiveRecipeFilters(filters) > 0
}

// The filter row is one family of chips: 44px for a finger, compact with a
// mouse on a wide screen, where the row sits beside the search field. Their
// labels keep the chips' 14px.
const filterCompact = 'desktop:min-h-8 desktop:gap-1 desktop:px-2.5'
const filterSelect =
	'h-11 shrink-0 desktop:h-8 desktop:min-h-8 desktop:pl-2.5 desktop:pr-7'

export default function RecipesIndex({ loaderData }: Route.ComponentProps) {
	useStaleRevalidate(loaderData)
	const {
		recipes,
		search,
		quality,
		favoritesOnly,
		toTryOnly,
		maxTime,
		metadataOptions,
		metadataFilters,
		sort,
		totalRecipeCount,
	} = loaderData
	const [searchParams, setSearchParams] = useSearchParams()
	const location = useLocation()
	const navigationType = useNavigationType()
	const intendedParams = useRef(searchParams)

	const secondaryFilterCount = countSecondaryRecipeFilters({
		maxTime,
		quality,
		metadataFilters,
	})
	const [filtersOpen, setFiltersOpen] = useState(() =>
		shouldOpenSecondaryRecipeFiltersOnLoad({
			maxTime,
			quality,
			metadataFilters,
		}),
	)
	const toolsRef = useRef<HTMLDivElement>(null)
	usePinnedHeaderOffset(toolsRef)
	const searchRef = useRef<HTMLInputElement>(null)
	// Controlled so "Clear search" in the no-results state empties the box too
	const [searchInput, setSearchInput] = useState(search)
	const searchTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
		undefined,
	)
	const untimedCount = maxTime
		? recipes.filter((r) => r.totalTime == null).length
		: 0
	const restrictions = [
		...(favoritesOnly ? ['Favorites'] : []),
		...(toTryOnly ? ['To try'] : []),
		...(maxTime ? [`${formatDuration(maxTime)} or less`] : []),
		...(quality === 'flagged' ? ['Flagged Recipes'] : []),
		...RECIPE_METADATA_DIMENSIONS.flatMap((dimension) => {
			const names = metadataOptions
				.filter(
					(option) =>
						option.dimension === dimension &&
						metadataFilters[dimension].includes(option.nameKey),
				)
				.map((option) => option.name)
			return names.length
				? [`${RECIPE_METADATA_LABELS[dimension]}: ${names.join(', ')}`]
				: []
		}),
	]

	// Back/Forward restores the URL's query; pending typing must not undo it.
	useEffect(() => {
		if (navigationType === 'POP') {
			clearTimeout(searchTimer.current)
			setSearchInput(search)
			intendedParams.current = searchParams
		}
	}, [location.key, navigationType, search, searchParams])
	useEffect(() => () => clearTimeout(searchTimer.current), [])

	const navigateParams = (params: URLSearchParams) => {
		intendedParams.current = params
		setSearchParams(params, { replace: true })
	}

	const paramsWithSearch = (value: string) => {
		const params = new URLSearchParams(intendedParams.current)
		if (value.trim()) params.set('search', value)
		else params.delete('search')
		return params
	}

	const handleSearchChange = (value: string) => {
		clearTimeout(searchTimer.current)
		const params = paramsWithSearch(value)
		searchTimer.current = setTimeout(() => {
			navigateParams(params)
		}, 300)
	}

	const pendingSearchParams = () => {
		clearTimeout(searchTimer.current)
		return paramsWithSearch(searchInput)
	}

	const handleMaxTimeChange = (value: string) => {
		const params = pendingSearchParams()
		if (value) {
			params.set('maxTime', value)
		} else {
			params.delete('maxTime')
		}
		navigateParams(params)
	}

	const handleFavoritesToggle = () => {
		const params = pendingSearchParams()
		if (params.get('favorites') === 'true') {
			params.delete('favorites')
		} else {
			params.set('favorites', 'true')
		}
		navigateParams(params)
	}

	const handleToTryToggle = () => {
		const params = pendingSearchParams()
		if (params.get('toTry') === 'true') {
			params.delete('toTry')
		} else {
			params.set('toTry', 'true')
		}
		navigateParams(params)
	}

	const handleSortChange = (value: string) => {
		const params = pendingSearchParams()
		if (value && value !== 'recent') {
			params.set('sort', value)
		} else {
			params.delete('sort')
		}
		navigateParams(params)
	}

	const handleMetadataToggle = (
		dimension: RecipeMetadataDimension,
		nameKey: string,
	) => {
		const params = pendingSearchParams()
		const selected = new Set(params.getAll(dimension))
		if (selected.has(nameKey)) selected.delete(nameKey)
		else selected.add(nameKey)
		params.delete(dimension)
		for (const option of metadataOptions) {
			if (option.dimension === dimension && selected.has(option.nameKey)) {
				params.append(dimension, option.nameKey)
			}
		}
		navigateParams(params)
	}

	const hasFilters = Boolean(
		search ||
		quality === 'flagged' ||
		favoritesOnly ||
		toTryOnly ||
		maxTime ||
		RECIPE_METADATA_DIMENSIONS.some(
			(dimension) => metadataFilters[dimension].length > 0,
		),
	)

	const handleClearSearch = () => {
		setSearchInput('')
		const params = pendingSearchParams()
		params.delete('search')
		navigateParams(params)
	}

	const handleClearFilters = () => {
		clearTimeout(searchTimer.current)
		setSearchInput('')
		// Preserve sort when clearing search and all restrictions
		const params = new URLSearchParams()
		if (sort !== 'recent') params.set('sort', sort)
		navigateParams(params)
	}

	const displayRecipes = recipes

	return (
		<div className="pb-[calc(var(--bottom-nav-h)+1rem+var(--bottom-nav-inset))] md:pb-6">
			<div>
				<TitleRow className="container-grid py-3 max-md:pb-0 md:py-4">
					<LibraryTitle active="recipes" className="md:hidden" />
					<TabTitle className="max-md:hidden">
						Recipes{' '}
						<span className="text-muted-foreground text-base font-normal">
							{/* While searching or filtering, the count says what you see. */}
							{hasFilters && displayRecipes.length !== totalRecipeCount
								? `(${displayRecipes.length} of ${totalRecipeCount})`
								: `(${totalRecipeCount})`}
						</span>
					</TabTitle>
					<div className="flex gap-2">
						<DropdownMenu modal={false}>
							<DropdownMenuTrigger asChild>
								<TitleAddButton
									aria-label="New Recipe"
									className="sm:h-auto sm:w-auto sm:rounded-lg sm:px-4 sm:py-2"
								>
									<span className="hidden sm:inline">New Recipe</span>
									<Icon
										name="chevron-down"
										size="sm"
										className="hidden sm:inline"
									/>
								</TitleAddButton>
							</DropdownMenuTrigger>
							<DropdownMenuContent align="end">
								<DropdownMenuItem asChild>
									<PushLink
										to="/recipes/import"
										className="text-primary font-medium"
									>
										<Icon name="link-2" size="sm" className="text-primary" />
										Import
									</PushLink>
								</DropdownMenuItem>
								<DropdownMenuItem asChild>
									<PushLink to="/recipes/new">
										<Icon name="pencil-1" size="sm" />
										Write a Recipe
									</PushLink>
								</DropdownMenuItem>
							</DropdownMenuContent>
						</DropdownMenu>
					</div>
				</TitleRow>
			</div>

			<div className="container-grid md:py-4">
				<LibrarySwitch active="recipes" className="max-md:hidden" />

				{/* On a phone this wrapper steps aside, so the search row pins for
				    the whole list rather than only inside it. */}
				<div className="max-md:contents md:mb-3 md:space-y-1.5">
					{/* On a phone the search row, and the chips while open, stay
					    pinned under the status bar, opaque, edge to edge. */}
					<div
						ref={toolsRef}
						data-pinned-header=""
						data-recipes-tools=""
						data-filters-open={filtersOpen ? '' : undefined}
						className="max-md:bg-background max-md:border-border max-md:sticky max-md:top-(--safe-top) max-md:z-30 max-md:-mx-4 max-md:border-b max-md:px-4 max-md:py-3.5 sm:max-md:-mx-8 sm:max-md:px-8 md:space-y-1.5"
					>
						<div className="flex items-center gap-2">
							<div className="relative flex-1">
								<Icon
									name="magnifying-glass"
									className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 -translate-y-1/2"
									size="sm"
								/>
								<Input
									ref={searchRef}
									type="search"
									inputMode="search"
									enterKeyHint="search"
									placeholder="Search by name or ingredient"
									aria-label="Search by name or ingredient"
									value={searchInput}
									onChange={(e) => {
										setSearchInput(e.target.value)
										handleSearchChange(e.target.value)
									}}
									// The clear button below replaces the browser's own.
									className={cn(
										'pl-9 [&::-webkit-search-cancel-button]:hidden',
										searchInput && 'pr-11',
									)}
								/>
								{searchInput ? (
									<button
										type="button"
										aria-label="Clear the search field"
										// Focus stays in the field, so the keyboard stays up.
										onMouseDown={(e) => e.preventDefault()}
										onClick={() => {
											handleClearSearch()
											searchRef.current?.focus()
										}}
										className="text-muted-foreground hover:text-foreground absolute inset-y-0 right-0 flex w-11 items-center justify-center transition-opacity active:opacity-60"
									>
										<Icon name="cross-1" size="sm" />
									</button>
								) : null}
							</div>
							<button
								type="button"
								onClick={() => setFiltersOpen((o) => !o)}
								aria-expanded={filtersOpen}
								aria-label={
									secondaryFilterCount > 0
										? `Toggle filters (${secondaryFilterCount} active)`
										: 'Toggle filters'
								}
								className={cn(
									// The field's shape and height, so the two read as one row.
									'relative flex size-11 shrink-0 items-center justify-center rounded-md border transition-colors md:hidden',
									filtersOpen || secondaryFilterCount > 0
										? 'border-primary/30 bg-primary-tint text-primary'
										: 'border-input bg-background text-muted-foreground',
								)}
							>
								<Icon name="mixer-horizontal" size="sm" />
								{secondaryFilterCount > 0 && (
									<span className="bg-primary-fill text-primary-foreground absolute -top-1 -right-1 flex size-4 items-center justify-center rounded-full text-[10px] font-bold">
										{secondaryFilterCount}
									</span>
								)}
							</button>
						</div>

						{/* Mobile 1-tap quick pills for Favorites and To try, always
						    visible under the search bar. */}
						<div className="mt-2 flex flex-wrap items-center gap-2 md:hidden">
							<Chip
								onClick={handleFavoritesToggle}
								aria-label={
									favoritesOnly ? 'Show all Recipes' : 'Show favorites only'
								}
								pressed={favoritesOnly}
								tone="tint"
								icon={favoritesOnly ? 'heart-filled' : 'heart'}
								className="shrink-0"
							>
								Favorites
							</Chip>
							<Chip
								onClick={handleToTryToggle}
								aria-label={toTryOnly ? 'Show all Recipes' : 'Show To try only'}
								pressed={toTryOnly}
								tone="tint"
								icon={toTryOnly ? 'bookmark-filled' : 'bookmark'}
								className="shrink-0"
							>
								To try
							</Chip>
						</div>

						{/* Secondary filters wrap cleanly on both phone (when open)
						    and desktop. On desktop Favorites and To try live inline
						    here too. */}
						<div
							data-recipes-chips=""
							className={cn(
								'flex-wrap items-center gap-2 max-md:mt-2 md:flex md:gap-1.5',
								filtersOpen ? 'flex' : 'hidden',
							)}
						>
							<ChipSelect
								value={sort}
								onChange={(e) => handleSortChange(e.target.value)}
								aria-label="Sort Recipes"
								active={sort !== 'recent'}
								tone="tint"
								className={filterSelect}
							>
								{SORT_OPTIONS.map((option) => (
									<option key={option.value} value={option.value}>
										{option.label}
									</option>
								))}
							</ChipSelect>
							<ChipSelect
								value={maxTime?.toString() ?? ''}
								onChange={(e) => handleMaxTimeChange(e.target.value)}
								aria-label="Filter by cook time"
								active={Boolean(maxTime)}
								tone="tint"
								className={filterSelect}
							>
								<option value="">Any time</option>
								<option value="30">30 min or less</option>
								<option value="60">1 hour or less</option>
								<option value="120">2 hours or less</option>
							</ChipSelect>
							<Chip
								onClick={handleFavoritesToggle}
								aria-label={
									favoritesOnly ? 'Show all Recipes' : 'Show favorites only'
								}
								pressed={favoritesOnly}
								tone="tint"
								icon={favoritesOnly ? 'heart-filled' : 'heart'}
								className={cn('hidden shrink-0 md:inline-flex', filterCompact)}
							>
								Favorites
							</Chip>
							<Chip
								onClick={handleToTryToggle}
								aria-label={toTryOnly ? 'Show all Recipes' : 'Show To try only'}
								pressed={toTryOnly}
								tone="tint"
								icon={toTryOnly ? 'bookmark-filled' : 'bookmark'}
								className={cn('hidden shrink-0 md:inline-flex', filterCompact)}
							>
								To try
							</Chip>
							{RECIPE_METADATA_DIMENSIONS.map((dimension) => {
								const options = metadataOptions.filter(
									(option) => option.dimension === dimension,
								)
								if (options.length === 0) return null
								const selectedCount = metadataFilters[dimension].length
								return (
									<DropdownMenu key={dimension} modal={false}>
										<DropdownMenuTrigger
											className={cn(
												chipClassName(selectedCount > 0, 'tint'),
												'shrink-0',
												filterCompact,
											)}
										>
											{RECIPE_METADATA_LABELS[dimension]}
											{selectedCount > 0 && ` · ${selectedCount}`}
											<Icon name="chevron-down" size="xs" />
										</DropdownMenuTrigger>
										<DropdownMenuContent align="start" className="min-w-44">
											<DropdownMenuLabel>
												{RECIPE_METADATA_LABELS[dimension]}
											</DropdownMenuLabel>
											{options.map((option) => (
												<DropdownMenuCheckboxItem
													key={option.id}
													checked={metadataFilters[dimension].includes(
														option.nameKey,
													)}
													onCheckedChange={() =>
														handleMetadataToggle(dimension, option.nameKey)
													}
													onSelect={(event) => event.preventDefault()}
												>
													{option.name}
												</DropdownMenuCheckboxItem>
											))}
										</DropdownMenuContent>
									</DropdownMenu>
								)
							})}
						</div>
					</div>
					{hasFilters && (
						<div
							data-recipes-filtered=""
							className="text-label text-muted-foreground flex flex-wrap items-center justify-between gap-x-3"
						>
							{/* On a phone the count leads, since the title has none. Wider,
							    the title carries it, so the line names the filters, or
							    counts for a search alone. */}
							<p className="flex flex-wrap gap-x-1.5 py-2">
								<span
									className={cn(
										'font-semibold',
										restrictions.length > 0 && 'md:hidden',
									)}
								>
									{displayRecipes.length} of {totalRecipeCount}{' '}
									{totalRecipeCount === 1 ? 'Recipe' : 'Recipes'}
								</span>
								{restrictions.length > 0 ? (
									<span className="max-md:before:mr-1.5 max-md:before:content-['·']">
										{restrictions.join(' · ')}
									</span>
								) : null}
								{untimedCount > 0 ? (
									<span className="text-muted-foreground before:mr-1.5 before:content-['·']">
										includes {untimedCount} untimed
									</span>
								) : null}
							</p>
							<button
								type="button"
								onClick={handleClearFilters}
								className="text-primary min-h-11 font-semibold transition-opacity active:opacity-60"
							>
								Clear search and filters
							</button>
						</div>
					)}
				</div>

				{displayRecipes.length > 0 ? (
					<RecipeCardGrid>
						{displayRecipes.map((recipe) => (
							<RecipeCard
								key={recipe.id}
								id={recipe.id}
								title={recipe.title}
								description={recipe.description}
								imageObjectKey={recipe.image?.objectKey}
								totalTime={recipe.totalTime}
								showUnknownTime={Boolean(maxTime)}
								isFavorite={recipe.isFavorite}
								toTry={recipe.toTry}
							/>
						))}
					</RecipeCardGrid>
				) : search ? (
					<SearchEmptyState
						query={search}
						restricted={restrictions.length > 0}
						onClearSearch={
							restrictions.length ? handleClearFilters : handleClearSearch
						}
					/>
				) : hasFilters ? (
					// "Clear search and filters" above the list is the way out.
					<div className="flex flex-col items-center justify-center py-16 text-center">
						<h2 className="font-serif text-xl">
							No Recipes match these filters
						</h2>
						{maxTime || favoritesOnly || toTryOnly ? (
							<p className="text-muted-foreground mt-2 max-w-sm">
								{(() => {
									const off =
										favoritesOnly && toTryOnly
											? 'Favorites or To try'
											: toTryOnly
												? 'To try'
												: favoritesOnly
													? 'Favorites'
													: null
									if (maxTime && off) {
										return `Try a longer time, or turn ${off} off.`
									}
									if (maxTime) return 'Try a longer time.'
									return `Turn ${off} off.`
								})()}
							</p>
						) : null}
					</div>
				) : (
					<div className="flex flex-col items-center justify-center py-16 text-center">
						<h2 className="font-serif text-xl">No Recipes yet</h2>
						<p className="text-muted-foreground mt-2 max-w-sm">
							Add one you already cook.
						</p>
						<div className="mt-6 flex gap-3">
							<Button asChild>
								<PushLink to="/recipes/import">
									<Icon name="link-2" size="sm" />
									Import
								</PushLink>
							</Button>
							<Button asChild variant="outline">
								<PushLink to="/recipes/new">
									<Icon name="plus" size="sm" />
									Write a Recipe
								</PushLink>
							</Button>
						</div>
					</div>
				)}
			</div>
		</div>
	)
}

function SearchEmptyState({
	query,
	restricted,
	onClearSearch,
}: {
	query: string
	restricted: boolean
	onClearSearch: () => void
}) {
	return (
		<div className="flex flex-col items-center justify-center py-16 text-center">
			<h2 className="font-serif text-xl">
				No Recipes match &ldquo;{query}&rdquo;
			</h2>
			<p className="text-muted-foreground mt-2 max-w-sm">
				{restricted ? 'Your filters may be hiding it.' : 'Check the spelling.'}
			</p>
			<div className="mt-6 flex gap-3">
				<Button variant="outline" onClick={onClearSearch}>
					{restricted ? 'Clear search and filters' : 'Clear search'}
				</Button>
				<Button asChild>
					<PushLink to="/recipes/import">
						<Icon name="link-2" size="sm" />
						Import
					</PushLink>
				</Button>
			</div>
		</div>
	)
}
