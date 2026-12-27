import { describe, expect, test } from 'vitest'
import {
	pickRecipeRowCue,
	sortRecipeMatchesAlphabetically,
	type RecipeSelectorRecipe,
} from './recipe-selector.tsx'

function makeRecipe(
	overrides: Partial<RecipeSelectorRecipe> = {},
): RecipeSelectorRecipe {
	return {
		id: 'r-1',
		title: 'Pasta',
		totalTime: 30,
		yieldAmount: null,
		yieldLabel: null,
		isFavorite: false,
		image: null,
		...overrides,
	}
}

describe('pickRecipeRowCue', () => {
	test('prefers Matches over On this week’s Plan, Shares, and Last planned', () => {
		const cue = pickRecipeRowCue({
			recipe: makeRecipe({
				onThisWeekPlan: true,
				sharedIngredients: ['coriander', 'lime'],
				lastPlannedDate: '2026-12-01',
			}),
			matchedIngredients: ['garlic', 'ginger', 'lime'],
			referenceDate: '2026-12-22',
		})
		expect(cue).toBe('Matches garlic, ginger')
	})

	test('prefers On this week’s Plan over Shares and Last planned', () => {
		const cue = pickRecipeRowCue({
			recipe: makeRecipe({
				onThisWeekPlan: true,
				sharedIngredients: ['coriander'],
				lastPlannedDate: '2026-12-01',
			}),
			matchedIngredients: [],
			referenceDate: '2026-12-22',
		})
		expect(cue).toBe('On this week’s Plan')
	})

	test('prefers Shares (single ingredient only) over Last planned', () => {
		const cue = pickRecipeRowCue({
			recipe: makeRecipe({
				onThisWeekPlan: false,
				sharedIngredients: ['coriander', 'cilantro'],
				lastPlannedDate: '2026-12-01',
			}),
			matchedIngredients: [],
			referenceDate: '2026-12-22',
		})
		expect(cue).toBe('Shares coriander')
	})

	test('shows Last planned when no higher-priority cue is present', () => {
		const cue = pickRecipeRowCue({
			recipe: makeRecipe({
				onThisWeekPlan: false,
				sharedIngredients: [],
				lastPlannedDate: '2026-12-01',
			}),
			matchedIngredients: [],
			referenceDate: '2026-12-22',
		})
		expect(cue).toBe('Last planned Dec 1')
	})

	test('includes year in Last planned when from a previous year', () => {
		const cue = pickRecipeRowCue({
			recipe: makeRecipe({
				lastPlannedDate: '2025-11-15',
			}),
			matchedIngredients: [],
			referenceDate: '2026-02-02',
		})
		expect(cue).toBe('Last planned Nov 15, 2025')
	})

	test('skips empty strings in sharedIngredients and falls back to Last planned', () => {
		expect(
			pickRecipeRowCue({
				recipe: makeRecipe({
					sharedIngredients: ['', 'coriander'],
					lastPlannedDate: '2026-12-01',
				}),
				matchedIngredients: [],
				referenceDate: '2026-12-22',
			}),
		).toBe('Shares coriander')

		expect(
			pickRecipeRowCue({
				recipe: makeRecipe({
					sharedIngredients: [''],
					lastPlannedDate: '2026-12-01',
				}),
				matchedIngredients: [],
				referenceDate: '2026-12-22',
			}),
		).toBe('Last planned Dec 1')
	})

	test('returns null when no cues are present', () => {
		expect(
			pickRecipeRowCue({
				recipe: makeRecipe({
					onThisWeekPlan: false,
					sharedIngredients: [],
					lastPlannedDate: null,
				}),
				matchedIngredients: [],
				referenceDate: '2026-12-22',
			}),
		).toBeNull()
	})
})

describe('sortRecipeMatchesAlphabetically', () => {
	test('sorts case-insensitively by title regardless of totalTime', () => {
		const matches = [
			{
				recipe: makeRecipe({ id: '1', title: 'Zucchini Pasta', totalTime: 15 }),
				matchedIngredients: [],
			},
			{
				recipe: makeRecipe({ id: '2', title: 'apple crisp', totalTime: 90 }),
				matchedIngredients: [],
			},
			{
				recipe: makeRecipe({ id: '3', title: 'Bean Stew', totalTime: null }),
				matchedIngredients: [],
			},
		]

		expect(
			sortRecipeMatchesAlphabetically(matches).map((m) => m.recipe.title),
		).toEqual(['apple crisp', 'Bean Stew', 'Zucchini Pasta'])
		// Does not mutate the caller's array.
		expect(matches.map((m) => m.recipe.title)).toEqual([
			'Zucchini Pasta',
			'apple crisp',
			'Bean Stew',
		])
	})
})
