import { expect, test } from 'vitest'
import { getImportPreview } from './+import-preview.ts'

const recipe = (title: string) => ({ title, ingredients: [], instructions: [] })
const WEEK = '2026-08-17T00:00:00.000Z'
const WEDNESDAY = '2026-08-19T00:00:00.000Z'
const entry = (recipe: string) => ({
	date: WEDNESDAY,
	mealType: 'dinner',
	recipe,
})
const meal = (title: string) => ({
	date: WEDNESDAY,
	items: [{ recipeTitle: title, scaleMultiplier: 1 }],
})

function full(sections: Record<string, unknown>) {
	return {
		format: 'quartermaster-full-export-v1',
		recipes: [recipe('Kofta')],
		...sections,
	}
}

test('a Recipes-only file lists its Recipes and nothing else', () => {
	expect(
		getImportPreview({
			recipeCount: 2,
			recipes: [recipe('Kofta'), recipe('Salad')],
		}),
	).toEqual({
		recipes: 2,
		menus: 0,
		recipeClassifications: 0,
		staples: 0,
		meals: 0,
		olderPlannedRecipes: 0,
		shoppingItems: 0,
		isFullExport: false,
	})
})

test('a full file lists each section by what the app shows', () => {
	expect(
		getImportPreview(
			full({
				menus: [{ title: 'Feast' }],
				recipeMetadataValues: [
					{ dimension: 'cuisine', name: 'Thai', nameKey: 'thai' },
				],
				householdIngredients: [
					{ displayName: 'Salt', canonicalKey: 'salt', isStaple: true },
				],
				mealPlans: [{ weekStart: WEEK, meals: [meal('Kofta')] }],
				shoppingLists: [{ name: 'Shopping', items: [{ name: 'lemons' }] }],
			}),
		),
	).toEqual({
		recipes: 1,
		menus: 1,
		recipeClassifications: 1,
		staples: 1,
		meals: 1,
		olderPlannedRecipes: 0,
		shoppingItems: 1,
		isFullExport: true,
	})
})

test('household ingredients that are not Staples are not counted as Staples', () => {
	const preview = getImportPreview(
		full({
			householdIngredients: [
				{ displayName: 'Salt', canonicalKey: 'salt', isStaple: true },
				{ displayName: 'Lemons', canonicalKey: 'lemons', isStaple: false },
				{ displayName: 'Rice', canonicalKey: 'rice', isStaple: false },
			],
		}),
	)

	expect(preview).toMatchObject({ staples: 1 })
})

test('a week with only older entries counts each entry as a planned Recipe', () => {
	const preview = getImportPreview(
		full({
			mealPlans: [
				{ weekStart: WEEK, entries: [entry('Kofta'), entry('Salad')] },
			],
		}),
	)

	expect(preview).toMatchObject({ meals: 0, olderPlannedRecipes: 2 })
})

test('a week that has Meals counts only its Meals, since its entries copy them', () => {
	const preview = getImportPreview(
		full({
			mealPlans: [
				{ weekStart: WEEK, meals: [meal('Kofta')], entries: [entry('Kofta')] },
				{ weekStart: '2026-08-24T00:00:00.000Z', entries: [entry('Salad')] },
			],
		}),
	)

	expect(preview).toMatchObject({ meals: 1, olderPlannedRecipes: 1 })
})

test('a week with an empty Meals list still counts its older entries', () => {
	const preview = getImportPreview(
		full({
			mealPlans: [{ weekStart: WEEK, meals: [], entries: [entry('Kofta')] }],
		}),
	)

	expect(preview).toMatchObject({ meals: 0, olderPlannedRecipes: 1 })
})

test('Shopping counts its items, across every list in the file', () => {
	const preview = getImportPreview(
		full({
			shoppingLists: [
				{ name: 'Shopping', items: [{ name: 'lemons' }, { name: 'bread' }] },
				{ name: 'Shopping', items: [{ name: 'milk' }] },
			],
		}),
	)

	expect(preview).toMatchObject({ shoppingItems: 3 })
})
