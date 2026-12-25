import { describe, expect, test } from 'vitest'
import { getCanonicalIngredientName } from './ingredient-identity.server.ts'
import {
	computeRecipePlanMetadata,
	computeSharedIngredients,
	filterPlanDiscoveryRecipes,
	formatLastPlannedDate,
	ingredientMatchDisplayName,
	type PlanDiscoveryFilterInput,
	type PlanDiscoveryFilterState,
} from './plan-discovery.ts'

function makeRecipe(
	overrides: Partial<PlanDiscoveryFilterInput> & { id: string; title: string },
): PlanDiscoveryFilterInput {
	return {
		totalTime: null,
		toTry: false,
		courses: [],
		seasons: [],
		ingredientNames: [],
		...overrides,
	}
}

describe('filterPlanDiscoveryRecipes', () => {
	const recipes: PlanDiscoveryFilterInput[] = [
		makeRecipe({
			id: 'r1',
			title: 'Garlic Flatbread',
			totalTime: 25,
			toTry: true,
			courses: ['side'],
			seasons: ['year-round'],
			ingredientNames: ['plain flour', 'garlic', 'olive oil'],
		}),
		makeRecipe({
			id: 'r2',
			title: 'Chickpea Curry',
			totalTime: 30,
			toTry: false,
			courses: ['main'],
			seasons: ['autumn', 'winter'],
			ingredientNames: ['chickpeas', 'garlic', 'baby spinach', 'ginger'],
		}),
		makeRecipe({
			id: 'r3',
			title: 'Slow Braised Beef',
			totalTime: 180,
			toTry: true,
			courses: ['main'],
			seasons: ['winter'],
			ingredientNames: ['beef chuck', 'red wine', 'carrots', 'garlic'],
		}),
		makeRecipe({
			id: 'r4',
			title: 'Miso Roasted Squash',
			totalTime: null,
			toTry: false,
			courses: ['main'],
			seasons: ['autumn'],
			ingredientNames: ['butternut squash', 'white miso', 'sesame oil'],
		}),
		makeRecipe({
			id: 'r5',
			title: 'Ciorbă de burtă',
			totalTime: 45,
			toTry: true,
			courses: ['main'],
			seasons: ['winter'],
			ingredientNames: ['tripe', 'sour cream', 'garlic'],
		}),
	]

	const noFilters: PlanDiscoveryFilterState = {
		search: '',
		toTryOnly: false,
		course: null,
		season: null,
		maxTime: null,
	}

	test('returns all recipes in original order with no filters', () => {
		const results = filterPlanDiscoveryRecipes(recipes, noFilters)
		expect(results.map((r) => r.recipe.id)).toEqual([
			'r1',
			'r2',
			'r3',
			'r4',
			'r5',
		])
		expect(results.every((r) => r.matchedIngredients.length === 0)).toBe(true)
	})

	test('filters by toTry only', () => {
		const results = filterPlanDiscoveryRecipes(recipes, {
			...noFilters,
			toTryOnly: true,
		})
		expect(results.map((r) => r.recipe.id)).toEqual(['r1', 'r3', 'r5'])
	})

	test('filters by course nameKey with whitespace/case normalization', () => {
		const results = filterPlanDiscoveryRecipes(recipes, {
			...noFilters,
			course: '  MAIN ',
		})
		expect(results.map((r) => r.recipe.id)).toEqual(['r2', 'r3', 'r4', 'r5'])
	})

	test('filters by season nameKey', () => {
		const results = filterPlanDiscoveryRecipes(recipes, {
			...noFilters,
			season: 'autumn',
		})
		expect(results.map((r) => r.recipe.id)).toEqual(['r2', 'r4'])
	})

	test('filters by maxTime, keeping unknown totalTime recipes', () => {
		const results = filterPlanDiscoveryRecipes(recipes, {
			...noFilters,
			maxTime: 30,
		})
		expect(results.map((r) => r.recipe.id)).toEqual(['r1', 'r2', 'r4'])
	})

	test('combines toTry, course, season, and maxTime with AND semantics', () => {
		const results = filterPlanDiscoveryRecipes(recipes, {
			search: '',
			toTryOnly: true,
			course: 'main',
			season: 'winter',
			maxTime: 45,
		})
		expect(results.map((r) => r.recipe.id)).toEqual(['r5'])
	})

	test('ranks title matches ahead of ingredient-only matches', () => {
		const results = filterPlanDiscoveryRecipes(recipes, {
			...noFilters,
			search: 'garlic',
		})
		expect(results[0]!.recipe.id).toBe('r1')
		expect(results[0]!.matchedIngredients).toEqual([])
		expect(results.slice(1).map((r) => r.recipe.id)).toEqual(['r2', 'r3', 'r5'])
		expect(
			results.slice(1).every((r) => r.matchedIngredients.includes('garlic')),
		).toBe(true)
	})

	test('finds recipes by multi-term search across title and ingredients', () => {
		const results = filterPlanDiscoveryRecipes(recipes, {
			...noFilters,
			search: 'chickpea ginger',
		})
		expect(results.map((r) => r.recipe.id)).toEqual(['r2'])
		expect(results[0]!.matchedIngredients).toEqual(['ginger'])
	})

	test('matches diacritics and handles typo tolerance in titles', () => {
		expect(
			filterPlanDiscoveryRecipes(recipes, {
				...noFilters,
				search: 'ciorba',
			}).map((r) => r.recipe.id),
		).toEqual(['r5'])

		expect(
			filterPlanDiscoveryRecipes(recipes, {
				...noFilters,
				search: 'flatbred',
			}).map((r) => r.recipe.id),
		).toEqual(['r1'])
	})

	test('ignores whitespace-only search queries', () => {
		const results = filterPlanDiscoveryRecipes(recipes, {
			...noFilters,
			search: '   ',
		})
		expect(results).toHaveLength(recipes.length)
	})

	test('excludes specified recipe IDs before filtering', () => {
		const results = filterPlanDiscoveryRecipes(recipes, noFilters, {
			excludeRecipeIds: ['r1', 'r3'],
		})
		expect(results.map((r) => r.recipe.id)).toEqual(['r2', 'r4', 'r5'])
	})

	test('does not match description or notes when searching (only title + non-heading ingredients)', () => {
		const withExtra = [
			makeRecipe({
				id: 'x1',
				title: 'Plain Toast',
				ingredientNames: ['bread', 'butter'],
				...({ description: 'Great with marmalade' } as object),
			}),
		]
		const results = filterPlanDiscoveryRecipes(withExtra, {
			...noFilters,
			search: 'marmalade',
		})
		expect(results).toEqual([])
	})

	test('falls back to full trimmed line when only a comma prep note matches', () => {
		const withNote = [
			makeRecipe({
				id: 'n1',
				title: 'Crisp Potatoes',
				ingredientNames: ['olive oil, for frying', 'potatoes'],
			}),
		]
		const results = filterPlanDiscoveryRecipes(withNote, {
			...noFilters,
			search: 'frying',
		})
		expect(results).toHaveLength(1)
		expect(results[0]!.matchedIngredients).toEqual(['olive oil, for frying'])
	})
})

describe('computeRecipePlanMetadata', () => {
	test('marks recipes planned within [weekStart, weekStart+6] as onThisWeekPlan', () => {
		const meta = computeRecipePlanMetadata(
			[
				{ recipeId: 'r-prev', date: new Date('2026-11-08T00:00:00.000Z') }, // Sunday before
				{ recipeId: 'r-mon', date: new Date('2026-11-09T00:00:00.000Z') }, // Monday start
				{ recipeId: 'r-sun', date: '2026-11-15' }, // Sunday end
				{ recipeId: 'r-next', date: new Date('2026-11-16T00:00:00.000Z') }, // Monday after
				{ recipeId: null, date: new Date('2026-11-10T00:00:00.000Z') }, // deleted recipe
			],
			'2026-11-09',
		)
		expect(meta.get('r-prev')).toEqual({
			onThisWeekPlan: false,
			lastPlannedDate: '2026-11-08',
		})
		expect(meta.get('r-mon')).toEqual({
			onThisWeekPlan: true,
			lastPlannedDate: null,
		})
		expect(meta.get('r-sun')).toEqual({
			onThisWeekPlan: true,
			lastPlannedDate: null,
		})
		// Future week should not show as last planned
		expect(meta.get('r-next')).toEqual({
			onThisWeekPlan: false,
			lastPlannedDate: null,
		})
		expect(meta.size).toBe(4)
	})

	test('picks the latest date strictly before weekStart for lastPlannedDate', () => {
		const meta = computeRecipePlanMetadata(
			[
				{ recipeId: 'r1', date: '2026-09-01' },
				{ recipeId: 'r1', date: '2026-11-04' },
				{ recipeId: 'r1', date: '2026-10-15' },
				{ recipeId: 'r1', date: '2026-11-11' }, // this week
				{ recipeId: 'r1', date: '2026-11-20' }, // next week
			],
			'2026-11-09',
		)
		expect(meta.get('r1')).toEqual({
			onThisWeekPlan: true,
			lastPlannedDate: '2026-11-04',
		})
	})

	test('handles empty meal list gracefully', () => {
		const meta = computeRecipePlanMetadata([], '2026-11-09')
		expect(meta.size).toBe(0)
	})

	test('never treats future planned dates as lastPlannedDate when browsing a future week', () => {
		const meta = computeRecipePlanMetadata(
			[
				{ recipeId: 'r1', date: '2026-11-05' }, // past relative to today
				{ recipeId: 'r1', date: '2026-11-18' }, // future relative to today, before browsed weekStart
				{ recipeId: 'r2', date: '2026-11-20' }, // only future
			],
			'2026-11-23', // browsing next week
			'2026-11-12', // today
		)
		expect(meta.get('r1')).toEqual({
			onThisWeekPlan: false,
			lastPlannedDate: '2026-11-05',
		})
		expect(meta.get('r2')).toEqual({
			onThisWeekPlan: false,
			lastPlannedDate: null,
		})
	})
})

describe('computeSharedIngredients', () => {
	test('returns empty shared ingredients when the week has no planned recipes', () => {
		const shared = computeSharedIngredients(
			[
				{ id: 'r1', ingredientNames: ['cilantro', 'lime'] },
				{ id: 'r2', ingredientNames: ['coriander', 'avocado'] },
			],
			new Set(),
			[],
			{ normalizeKey: getCanonicalIngredientName },
		)
		expect(shared.get('r1')).toEqual({
			sharedIngredients: [],
			sharedIngredientScore: 0,
		})
		expect(shared.get('r2')).toEqual({
			sharedIngredients: [],
			sharedIngredientScore: 0,
		})
	})

	test('normalizes synonyms/modifiers and excludes Household Staples', () => {
		const shared = computeSharedIngredients(
			[
				{
					id: 'planned',
					ingredientNames: [
						'fresh cilantro, chopped',
						'olive oil',
						'scallions',
						'sea salt',
						'red onion, sliced',
					],
				},
				{
					id: 'candidate',
					ingredientNames: [
						'coriander, chopped',
						'olive oil',
						'spring onions',
						'salt',
						'salt and black pepper',
						'red onion',
					],
				},
			],
			new Set(['planned']),
			['olive oil', 'salt', 'black pepper'],
			{ normalizeKey: getCanonicalIngredientName },
		)
		// Planned recipe itself gets no shared cue
		expect(shared.get('planned')).toEqual({
			sharedIngredients: [],
			sharedIngredientScore: 0,
		})
		const cand = shared.get('candidate')!
		expect(cand.sharedIngredientScore).toBeGreaterThan(0)
		// Staples (olive oil, salt, sea salt, compound salt and black pepper) must be excluded
		expect(cand.sharedIngredients).not.toContain('olive oil')
		expect(cand.sharedIngredients).not.toContain('salt')
		expect(cand.sharedIngredients).not.toContain('sea salt')
		expect(cand.sharedIngredients).not.toContain('salt and black pepper')
		expect(cand.sharedIngredients).toContain('coriander')
		expect(cand.sharedIngredients).toContain('red onion')
		// spring onions matches scallions via getCanonicalIngredientName
		expect(cand.sharedIngredients.some((n) => n.includes('spring onion'))).toBe(
			true,
		)
	})

	test('excludes sea salt and compound salt and black pepper when salt and black pepper are Staples', () => {
		const shared = computeSharedIngredients(
			[
				{
					id: 'planned',
					ingredientNames: [
						'sea salt',
						'flaky sea salt',
						'salt and black pepper',
						'garlic',
					],
				},
				{
					id: 'candidate',
					ingredientNames: [
						'kosher salt',
						'coarse kosher salt',
						'salt & black pepper',
						'garlic',
					],
				},
			],
			new Set(['planned']),
			['salt', 'black pepper'],
			{ normalizeKey: getCanonicalIngredientName },
		)
		expect(shared.get('candidate')!.sharedIngredients).toEqual(['garlic'])
	})

	test('weights rarer shared ingredients higher than ubiquitous ingredients via IDF', () => {
		const recipes = [
			{ id: 'planned', ingredientNames: ['onion', 'tamarind'] },
			{ id: 'common-only', ingredientNames: ['onion'] },
			{ id: 'rare-match', ingredientNames: ['tamarind'] },
			{ id: 'd1', ingredientNames: ['onion', 'carrot'] },
			{ id: 'd2', ingredientNames: ['onion', 'celery'] },
			{ id: 'd3', ingredientNames: ['onion', 'potato'] },
			{ id: 'd4', ingredientNames: ['onion', 'broccoli'] },
		]
		const shared = computeSharedIngredients(recipes, new Set(['planned']), [], {
			normalizeKey: getCanonicalIngredientName,
		})
		expect(shared.get('rare-match')!.sharedIngredientScore).toBeGreaterThan(
			shared.get('common-only')!.sharedIngredientScore,
		)
		expect(shared.get('rare-match')!.sharedIngredients).toEqual(['tamarind'])
		expect(shared.get('common-only')!.sharedIngredients).toEqual(['onion'])
	})

	test('deduplicates repeated ingredients within the same recipe', () => {
		const shared = computeSharedIngredients(
			[
				{ id: 'planned', ingredientNames: ['feta'] },
				{ id: 'cand1', ingredientNames: ['feta', 'feta, crumbled'] },
				{ id: 'cand2', ingredientNames: ['feta'] },
			],
			new Set(['planned']),
			[],
			{ normalizeKey: getCanonicalIngredientName },
		)
		expect(shared.get('cand1')!.sharedIngredients).toEqual(['feta'])
		expect(shared.get('cand1')!.sharedIngredientScore).toBeCloseTo(
			shared.get('cand2')!.sharedIngredientScore,
		)
	})

	test('excludes a staple saved under a synonym spelling', () => {
		const shared = computeSharedIngredients(
			[
				{ id: 'planned', ingredientNames: ['plain flour', 'milk'] },
				{ id: 'cand', ingredientNames: ['all-purpose flour', 'milk'] },
			],
			new Set(['planned']),
			['flour'],
			{ normalizeKey: getCanonicalIngredientName },
		)
		expect(shared.get('cand')!.sharedIngredients).toEqual(['milk'])
	})
})

describe('helpers', () => {
	test('ingredientMatchDisplayName trims comma notes and parentheticals', () => {
		expect(ingredientMatchDisplayName('red onion, thinly sliced')).toBe(
			'red onion',
		)
		expect(ingredientMatchDisplayName('flour (for dusting)')).toBe('flour')
		expect(ingredientMatchDisplayName('  Garlic  ')).toBe('Garlic')
	})

	test('formatLastPlannedDate omits current year and includes older years', () => {
		expect(formatLastPlannedDate('2026-11-10', '2026-11-16')).toBe('Nov 10')
		expect(formatLastPlannedDate('2025-12-28', '2026-01-05')).toBe(
			'Dec 28, 2025',
		)
	})
})
