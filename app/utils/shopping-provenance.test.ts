import { describe, expect, test } from 'vitest'
import {
	buildShoppingMealSources,
	formatShoppingMealAmounts,
	formatShoppingMealSource,
	type RawMealContribution,
} from './shopping-provenance.ts'

describe('shopping-provenance', () => {
	test('returns empty array when there are no contributions', () => {
		expect(buildShoppingMealSources([])).toEqual([])
	})

	test('ignores orphan contributions where mealId is null', () => {
		const contributions: RawMealContribution[] = [
			{
				mealId: null,
				quantity: '2',
				unit: 'cups',
				meal: null,
			},
			{
				mealId: 'm1',
				quantity: '1',
				unit: 'cup',
				meal: {
					id: 'm1',
					date: new Date('2026-12-24T00:00:00.000Z'),
					label: 'dinner',
					sourceMenu: null,
					recipeItems: [{ recipeTitle: 'Lentil Soup' }],
				},
			},
		]

		expect(buildShoppingMealSources(contributions)).toEqual([
			{
				mealId: 'm1',
				dateStr: '2026-12-24',
				label: 'dinner',
				title: 'Lentil Soup',
				amounts: [{ quantity: '1', unit: 'cup' }],
			},
		])
	})

	test('ignores contributions where meal relation is null even if mealId is present', () => {
		const contributions: RawMealContribution[] = [
			{
				mealId: 'ghost',
				quantity: '1',
				unit: null,
				meal: null,
			},
		]
		expect(buildShoppingMealSources(contributions)).toEqual([])
	})

	test('prefers sourceMenu title over listing individual recipe items', () => {
		const contributions: RawMealContribution[] = [
			{
				mealId: 'm-menu',
				quantity: '2',
				unit: 'tbsp',
				meal: {
					id: 'm-menu',
					date: new Date('2026-12-26T00:00:00.000Z'),
					label: 'dinner',
					sourceMenu: { title: 'Terrace Dinner' },
					recipeItems: [
						{ recipeTitle: 'Hummus' },
						{ recipeTitle: 'Flatbread' },
						{ recipeTitle: 'Roasted Peppers' },
					],
				},
			},
		]
		expect(buildShoppingMealSources(contributions)[0]?.title).toBe(
			'Terrace Dinner',
		)
	})

	test('uses single recipe title when no sourceMenu', () => {
		const contributions: RawMealContribution[] = [
			{
				mealId: 'm-single',
				quantity: null,
				unit: null,
				meal: {
					id: 'm-single',
					date: new Date('2026-12-23T00:00:00.000Z'),
					label: 'lunch',
					sourceMenu: null,
					recipeItems: [{ recipeTitle: 'Tomato Soup' }],
				},
			},
		]
		expect(buildShoppingMealSources(contributions)[0]?.title).toBe(
			'Tomato Soup',
		)
	})

	test('summarizes multiple recipe items cleanly when no sourceMenu', () => {
		const two: RawMealContribution[] = [
			{
				mealId: 'm2',
				quantity: '1',
				unit: null,
				meal: {
					id: 'm2',
					date: new Date('2026-12-23T00:00:00.000Z'),
					label: null,
					sourceMenu: null,
					recipeItems: [
						{ recipeTitle: 'Roast Chicken' },
						{ recipeTitle: 'Potatoes' },
					],
				},
			},
		]
		const three: RawMealContribution[] = [
			{
				mealId: 'm3',
				quantity: '1',
				unit: null,
				meal: {
					id: 'm3',
					date: new Date('2026-12-23T00:00:00.000Z'),
					label: null,
					sourceMenu: null,
					recipeItems: [
						{ recipeTitle: 'Roast Chicken' },
						{ recipeTitle: 'Potatoes' },
						{ recipeTitle: 'Salad' },
					],
				},
			},
		]
		expect(buildShoppingMealSources(two)[0]?.title).toBe(
			'Roast Chicken, Potatoes',
		)
		expect(buildShoppingMealSources(three)[0]?.title).toBe(
			'Roast Chicken, Potatoes +1',
		)
	})

	test('falls back to Meal label or Planned Meal when no sourceMenu or recipeItems', () => {
		const labeled: RawMealContribution[] = [
			{
				mealId: 'm-label',
				quantity: '1',
				unit: null,
				meal: {
					id: 'm-label',
					date: new Date('2026-12-23T00:00:00.000Z'),
					label: 'breakfast',
					sourceMenu: null,
					recipeItems: [],
				},
			},
		]
		const unlabeled: RawMealContribution[] = [
			{
				mealId: 'm-none',
				quantity: '1',
				unit: null,
				meal: {
					id: 'm-none',
					date: new Date('2026-12-23T00:00:00.000Z'),
					label: null,
					sourceMenu: null,
					recipeItems: [],
				},
			},
		]
		expect(buildShoppingMealSources(labeled)[0]?.title).toBe('Breakfast')
		expect(buildShoppingMealSources(unlabeled)[0]?.title).toBe('Planned Meal')
	})

	test('sorts multi-Meal rows chronologically by date then title', () => {
		const contributions: RawMealContribution[] = [
			{
				mealId: 'm-late',
				quantity: '1',
				unit: 'cup',
				meal: {
					id: 'm-late',
					date: new Date('2026-12-26T00:00:00.000Z'),
					label: 'dinner',
					sourceMenu: null,
					recipeItems: [{ recipeTitle: 'Pasta' }],
				},
			},
			{
				mealId: 'm-early-b',
				quantity: '2',
				unit: 'cups',
				meal: {
					id: 'm-early-b',
					date: new Date('2026-12-22T00:00:00.000Z'),
					label: 'dinner',
					sourceMenu: null,
					recipeItems: [{ recipeTitle: 'Zucchini Stew' }],
				},
			},
			{
				mealId: 'm-early-a',
				quantity: '1',
				unit: 'cup',
				meal: {
					id: 'm-early-a',
					date: new Date('2026-12-22T00:00:00.000Z'),
					label: 'lunch',
					sourceMenu: null,
					recipeItems: [{ recipeTitle: 'Apple Salad' }],
				},
			},
		]

		expect(
			buildShoppingMealSources(contributions).map((source) => source.mealId),
		).toEqual(['m-early-a', 'm-early-b', 'm-late'])
	})

	test('combines multiple contributions from the same mealId in order instead of dropping the second', () => {
		const contributions: RawMealContribution[] = [
			{
				mealId: 'm1',
				quantity: '1',
				unit: 'cup',
				meal: {
					id: 'm1',
					date: new Date('2026-12-24T00:00:00.000Z'),
					label: 'dinner',
					sourceMenu: null,
					recipeItems: [{ recipeTitle: 'Curry' }],
				},
			},
			{
				mealId: 'm1',
				quantity: '2',
				unit: 'tbsp',
				meal: {
					id: 'm1',
					date: new Date('2026-12-24T00:00:00.000Z'),
					label: 'dinner',
					sourceMenu: null,
					recipeItems: [{ recipeTitle: 'Curry' }],
				},
			},
		]
		const sources = buildShoppingMealSources(contributions)
		expect(sources).toHaveLength(1)
		expect(sources[0]?.amounts).toEqual([
			{ quantity: '1', unit: 'cup' },
			{ quantity: '2', unit: 'tbsp' },
		])
		expect(formatShoppingMealAmounts(sources[0]!.amounts)).toBe(
			'1 cup + 2 tbsp',
		)
	})

	test('handles ISO date strings from serialized loader data', () => {
		const contributions: RawMealContribution[] = [
			{
				mealId: 'm-iso',
				quantity: '3',
				unit: null,
				meal: {
					id: 'm-iso',
					date: '2026-12-24T00:00:00.000Z',
					label: 'dinner',
					sourceMenu: null,
					recipeItems: [{ recipeTitle: 'Tacos' }],
				},
			},
		]
		expect(buildShoppingMealSources(contributions)[0]?.dateStr).toBe(
			'2026-12-24',
		)
	})

	test('formats source line with Today, short day, optional label, and title', () => {
		expect(
			formatShoppingMealSource(
				{
					mealId: 'm1',
					dateStr: '2026-12-22',
					label: 'dinner',
					title: 'Soup',
					amounts: [{ quantity: '1', unit: 'cup' }],
				},
				'2026-12-22',
			),
		).toBe('Today Dinner · Soup')
		expect(
			formatShoppingMealSource(
				{
					mealId: 'm2',
					dateStr: '2026-12-25',
					label: null,
					title: 'Terrace Dinner',
					amounts: [],
				},
				'2026-12-22',
			),
		).toBe('Fri 25 · Terrace Dinner')
	})
})
