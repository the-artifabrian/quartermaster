import { addDaysUTC, parseDate, serializeDate } from './date.ts'
import { householdIngredientKey } from './household-ingredient.ts'
import { recipeMetadataNameKey } from './recipe-metadata.ts'
import {
	normalizeSearchText,
	searchTerms,
	titleMatchRank,
} from './recipe-search.ts'

export type PlanDiscoveryMetadataOption = {
	name: string
	nameKey: string
}

export type PlanDiscoveryFilterState = {
	search: string
	toTryOnly: boolean
	course: string | null
	season: string | null
	maxTime: number | null
}

export type PlanDiscoveryFilterInput = {
	id: string
	title: string
	totalTime: number | null
	toTry?: boolean
	courses?: readonly string[]
	seasons?: readonly string[]
	ingredientNames?: readonly string[]
}

export type PlanDiscoveryMatch<T extends PlanDiscoveryFilterInput> = {
	recipe: T
	/** Non-heading ingredient names that matched search terms not in the title. */
	matchedIngredients: string[]
}

export type RecipePlanMetadata = {
	onThisWeekPlan: boolean
	lastPlannedDate: string | null
}

export type SharedIngredientMatch = {
	sharedIngredients: string[]
	sharedIngredientScore: number
}

/**
 * Clean a raw ingredient line's name for compact UI cues (stripping
 * parentheticals and comma-separated prep notes).
 */
export function ingredientMatchDisplayName(rawName: string): string {
	return rawName
		.replace(/\([^)]*\)/g, '')
		.split(',')[0]!
		.replace(/\s+/g, ' ')
		.trim()
}

/**
 * Filter and rank Recipes for Plan → Add Meal discovery.
 *
 * - Unknown `totalTime` (`null`) passes `maxTime`, matching the Recipes tab:
 *   unknown does not mean slow.
 * - Text search checks `title` and non-heading `ingredientNames` only, ranking
 *   title matches strictly ahead of ingredient-only matches.
 */
export function filterPlanDiscoveryRecipes<T extends PlanDiscoveryFilterInput>(
	recipes: readonly T[],
	filters: PlanDiscoveryFilterState,
	options?: { excludeRecipeIds?: readonly string[] },
): PlanDiscoveryMatch<T>[] {
	const excluded = new Set(options?.excludeRecipeIds ?? [])
	const courseKey = filters.course ? recipeMetadataNameKey(filters.course) : ''
	const seasonKey = filters.season ? recipeMetadataNameKey(filters.season) : ''
	const maxTime = filters.maxTime

	const filtered = recipes.filter((recipe) => {
		if (excluded.has(recipe.id)) return false
		if (filters.toTryOnly && !recipe.toTry) return false
		if (courseKey && !(recipe.courses ?? []).includes(courseKey)) return false
		if (seasonKey && !(recipe.seasons ?? []).includes(seasonKey)) return false
		if (
			maxTime != null &&
			recipe.totalTime != null &&
			recipe.totalTime > maxTime
		) {
			return false
		}
		return true
	})

	const terms = searchTerms(filters.search)
	if (terms.length === 0) {
		return filtered.map((recipe) => ({ recipe, matchedIngredients: [] }))
	}

	return filtered
		.map((recipe, index) => {
			const titleRank = titleMatchRank(recipe.title, terms)
			if (titleRank !== null) {
				return {
					recipe,
					index,
					rank: titleRank,
					matchedIngredients: [] as string[],
				}
			}

			const normalizedTitle = normalizeSearchText(recipe.title)
			const ingredientNames = recipe.ingredientNames ?? []
			const normalizedIngredients = ingredientNames.map((name) => {
				const raw = name.replace(/\s+/g, ' ').trim()
				const display = ingredientMatchDisplayName(raw)
				return {
					raw,
					display,
					displayNorm: normalizeSearchText(display),
					rawNorm: normalizeSearchText(raw),
				}
			})

			const allMatch = terms.every(
				(term) =>
					normalizedTitle.includes(term) ||
					normalizedIngredients.some((ing) => ing.rawNorm.includes(term)),
			)
			if (!allMatch) return null

			// Record the unique display names of ingredients that matched terms not
			// already present in the title. Prefer matching the clean display name;
			// fall back to the full trimmed line when only a note matched (so
			// searching "frying" does not cue "Matches olive oil").
			const ingredientTerms = terms.filter(
				(term) => !normalizedTitle.includes(term),
			)
			const matchedIngredients: string[] = []
			const seen = new Set<string>()
			for (const term of ingredientTerms) {
				const displayMatch = normalizedIngredients.find(
					(ing) => ing.display && ing.displayNorm.includes(term),
				)
				const match =
					displayMatch ??
					normalizedIngredients.find(
						(ing) => ing.raw && ing.rawNorm.includes(term),
					)
				if (!match) continue
				const label = displayMatch ? match.display : match.raw
				const key = label.toLowerCase()
				if (seen.has(key)) continue
				seen.add(key)
				matchedIngredients.push(label)
			}

			return { recipe, index, rank: 4, matchedIngredients }
		})
		.filter((entry): entry is NonNullable<typeof entry> => entry !== null)
		.sort((a, b) => a.rank - b.rank || a.index - b.index)
		.map(({ recipe, matchedIngredients }) => ({ recipe, matchedIngredients }))
}

/**
 * Derive factual planning metadata strictly from `MealRecipeItem` / `Meal.date`:
 * - `onThisWeekPlan`: whether the Recipe appears on any Meal in `[weekStart, weekStart+6]`.
 * - `lastPlannedDate`: the latest `yyyy-MM-dd` strictly before `weekStart` (and
 *   on or before `todayStr` when provided, so future Meals are never labelled
 *   "Last planned").
 *
 * Never reads or implies cook history.
 */
export function computeRecipePlanMetadata(
	mealItems: readonly { recipeId: string | null; date: Date | string }[],
	weekStartStr: string,
	todayStr?: string,
): Map<string, RecipePlanMetadata> {
	const weekEndStr = serializeDate(addDaysUTC(parseDate(weekStartStr), 6))
	const result = new Map<string, RecipePlanMetadata>()

	for (const item of mealItems) {
		if (!item.recipeId) continue
		const dateStr =
			typeof item.date === 'string'
				? item.date.slice(0, 10)
				: serializeDate(item.date)
		const existing = result.get(item.recipeId) ?? {
			onThisWeekPlan: false,
			lastPlannedDate: null,
		}
		if (dateStr >= weekStartStr && dateStr <= weekEndStr) {
			existing.onThisWeekPlan = true
		} else if (dateStr < weekStartStr && (!todayStr || dateStr <= todayStr)) {
			if (!existing.lastPlannedDate || dateStr > existing.lastPlannedDate) {
				existing.lastPlannedDate = dateStr
			}
		}
		result.set(item.recipeId, existing)
	}

	return result
}

const SALT_STAPLE_VARIANT_RE =
	/^(?:(?:sea|kosher|table|flaky|fine|coarse)\s+)+salt$/i

function isExcludedStapleName(
	rawName: string,
	excludedStaples: ReadonlySet<string>,
	normalize: (name: string) => string,
): boolean {
	const checkOne = (value: string) => {
		const exact = householdIngredientKey(value)
		const canonical = normalize(value)
		if (excludedStaples.has(exact) || excludedStaples.has(canonical)) {
			return true
		}
		const clean = ingredientMatchDisplayName(value)
		if (clean !== value) {
			const cleanExact = householdIngredientKey(clean)
			const cleanCanonical = normalize(clean)
			if (
				excludedStaples.has(cleanExact) ||
				excludedStaples.has(cleanCanonical)
			) {
				return true
			}
		}
		if (
			excludedStaples.has('salt') &&
			(SALT_STAPLE_VARIANT_RE.test(exact) ||
				SALT_STAPLE_VARIANT_RE.test(canonical))
		) {
			return true
		}
		return false
	}

	if (checkOne(rawName)) return true

	// Mirror isPlainBasicIngredient: "salt and black pepper" is excluded when
	// every part matches a Household Staple.
	const base = ingredientMatchDisplayName(rawName)
	const parts = base.split(/\s+(?:and|&)\s+/i)
	if (parts.length > 1) {
		return parts.every((part) => {
			const trimmed = part.trim()
			return trimmed.length > 0 && checkOne(trimmed)
		})
	}
	return false
}

/**
 * Compute IDF-weighted shared ingredients between candidate Recipes and the
 * Recipes already planned this week, excluding Household Staples.
 *
 * Recipes already in `plannedRecipeIds` receive no shared cue.
 */
export function computeSharedIngredients(
	recipes: readonly { id: string; ingredientNames: readonly string[] }[],
	plannedRecipeIds: ReadonlySet<string>,
	stapleNames: readonly string[],
	options?: {
		normalizeKey?: (name: string) => string
	},
): Map<string, SharedIngredientMatch> {
	const result = new Map<string, SharedIngredientMatch>()
	for (const recipe of recipes) {
		result.set(recipe.id, {
			sharedIngredients: [],
			sharedIngredientScore: 0,
		})
	}
	if (plannedRecipeIds.size === 0 || recipes.length === 0) return result

	const normalize = options?.normalizeKey ?? householdIngredientKey
	const excludedStaples = new Set<string>()
	for (const staple of stapleNames) {
		const exact = householdIngredientKey(staple)
		if (exact) excludedStaples.add(exact)
		const canonical = normalize(staple)
		if (canonical) excludedStaples.add(canonical)
	}

	// Build each recipe's deduplicated set of non-staple canonical keys and a
	// readable display label per canonical key.
	const recipeKeys = new Map<string, Map<string, string>>()
	const docFreq = new Map<string, number>()

	for (const recipe of recipes) {
		const keys = new Map<string, string>()
		for (const rawName of recipe.ingredientNames) {
			const trimmed = rawName.trim()
			if (!trimmed) continue
			const canonical = normalize(trimmed)
			if (!canonical) continue
			if (isExcludedStapleName(trimmed, excludedStaples, normalize)) {
				continue
			}
			if (!keys.has(canonical)) {
				keys.set(canonical, ingredientMatchDisplayName(trimmed))
			}
		}
		recipeKeys.set(recipe.id, keys)
		for (const canonical of keys.keys()) {
			docFreq.set(canonical, (docFreq.get(canonical) ?? 0) + 1)
		}
	}

	// Collect the week's planned ingredient keys (and preferred display label).
	const plannedKeys = new Map<string, string>()
	for (const recipe of recipes) {
		if (!plannedRecipeIds.has(recipe.id)) continue
		const keys = recipeKeys.get(recipe.id)
		if (!keys) continue
		for (const [canonical, display] of keys) {
			if (!plannedKeys.has(canonical)) plannedKeys.set(canonical, display)
		}
	}
	if (plannedKeys.size === 0) return result

	const totalRecipes = recipes.length
	const idfFor = (key: string) =>
		Math.log((totalRecipes + 1) / ((docFreq.get(key) ?? 0) + 1)) + 1

	for (const recipe of recipes) {
		if (plannedRecipeIds.has(recipe.id)) continue
		const keys = recipeKeys.get(recipe.id)
		if (!keys) continue
		const matches: Array<{ display: string; idf: number }> = []
		let score = 0
		for (const [canonical, display] of keys) {
			if (!plannedKeys.has(canonical)) continue
			const idf = idfFor(canonical)
			score += idf
			matches.push({ display: display || plannedKeys.get(canonical)!, idf })
		}
		if (matches.length === 0) continue
		matches.sort((a, b) => b.idf - a.idf || a.display.localeCompare(b.display))
		result.set(recipe.id, {
			sharedIngredients: matches.map((m) => m.display),
			sharedIngredientScore: score,
		})
	}

	return result
}

const SHORT_MONTH_DAY = new Intl.DateTimeFormat('en-US', {
	month: 'short',
	day: 'numeric',
	timeZone: 'UTC',
})

const SHORT_MONTH_DAY_YEAR = new Intl.DateTimeFormat('en-US', {
	month: 'short',
	day: 'numeric',
	year: 'numeric',
	timeZone: 'UTC',
})

/**
 * Format a `yyyy-MM-dd` date concisely for "Last planned …" cues.
 */
export function formatLastPlannedDate(
	dateStr: string,
	referenceDateStr?: string,
): string {
	const parsed = parseDate(dateStr)
	const refYear = referenceDateStr
		? Number(referenceDateStr.slice(0, 4))
		: new Date().getUTCFullYear()
	if (parsed.getUTCFullYear() === refYear) {
		return SHORT_MONTH_DAY.format(parsed)
	}
	return SHORT_MONTH_DAY_YEAR.format(parsed)
}
