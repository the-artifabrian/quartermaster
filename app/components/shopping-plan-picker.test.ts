import { describe, expect, test } from 'vitest'
import {
	formatChangedLineUpdateToast,
	formatFromPlanCtaLabel,
	mergeRefreshedWeekState,
} from './shopping-plan-picker.tsx'
import { type PlanPickerDay } from '#app/utils/shopping-plan-picker.ts'

describe('formatFromPlanCtaLabel', () => {
	test('uses unified "Add N to Next shop" copy when items are picked', () => {
		expect(formatFromPlanCtaLabel(1)).toBe('Add 1 to Next shop')
		expect(formatFromPlanCtaLabel(5)).toBe('Add 5 to Next shop')
	})

	test('falls back to "Add to Next shop" when count is 0 or negative', () => {
		expect(formatFromPlanCtaLabel(0)).toBe('Add to Next shop')
		expect(formatFromPlanCtaLabel(-2)).toBe('Add to Next shop')
	})
})

describe('formatChangedLineUpdateToast', () => {
	test('reports success when contributions changed without skipped checked items', () => {
		expect(
			formatChangedLineUpdateToast({
				createdRowCount: 0,
				attachedCount: 0,
				updatedContributionCount: 1,
				removedContributionCount: 0,
				promotedRowCount: 0,
				skippedCheckedNames: [],
			}),
		).toEqual({
			level: 'success',
			message: 'Shopping updated',
		})
	})

	test('reports success with skipped checked note when both changed and skipped', () => {
		const toast = formatChangedLineUpdateToast({
			createdRowCount: 1,
			updatedContributionCount: 0,
			removedContributionCount: 0,
			promotedRowCount: 0,
			skippedCheckedNames: ['onion'],
		})
		expect(toast.level).toBe('success')
		expect(toast.message).toContain('onion')
	})

	test('reports info with skipped checked note when nothing changed except skipped items', () => {
		const toast = formatChangedLineUpdateToast({
			createdRowCount: 0,
			attachedCount: 0,
			updatedContributionCount: 0,
			removedContributionCount: 0,
			promotedRowCount: 0,
			skippedCheckedNames: ['garlic'],
		})
		expect(toast.level).toBe('info')
		expect(toast.message).toContain('garlic')
	})

	test('reports info when Shopping is already up to date', () => {
		expect(
			formatChangedLineUpdateToast({
				createdRowCount: 0,
				attachedCount: 0,
				updatedContributionCount: 0,
				removedContributionCount: 0,
				promotedRowCount: 0,
				skippedCheckedNames: [],
			}),
		).toEqual({
			level: 'info',
			message: 'Shopping is up to date',
		})
	})
})

describe('mergeRefreshedWeekState', () => {
	const days: PlanPickerDay[] = [
		{
			date: '2026-12-27',
			label: 'Sun 27',
			meals: [
				{
					id: 'meal-updated',
					title: 'Roast Chicken',
					label: 'Dinner',
					recipeTitles: ['Roast Chicken'],
					lines: [
						{
							canonicalName: 'chicken',
							name: 'chicken',
							quantity: '2',
							unit: null,
							status: 'added',
						},
						{
							canonicalName: 'rosemary',
							name: 'rosemary',
							quantity: '1',
							unit: 'sprig',
							status: 'needed',
						},
					],
				},
				{
					id: 'meal-other',
					title: 'Pasta',
					label: 'Lunch',
					recipeTitles: ['Pasta'],
					lines: [
						{
							canonicalName: 'pasta',
							name: 'pasta',
							quantity: '200',
							unit: 'g',
							status: 'needed',
						},
						{
							canonicalName: 'garlic',
							name: 'garlic',
							quantity: '2',
							unit: 'cloves',
							status: 'needed',
						},
						{
							canonicalName: 'cheese',
							name: 'cheese',
							quantity: '50',
							unit: 'g',
							status: 'added',
						},
					],
				},
			],
		},
	]

	test('preserves unaffected Meals ticks and collapse state while refreshing the target Meal', () => {
		const next = mergeRefreshedWeekState({
			days,
			today: '2026-12-27',
			prevPicks: new Map([
				['meal-updated', new Set(['chicken'])],
				// User manually unticked garlic and had stale cheese selected.
				['meal-other', new Set(['pasta', 'cheese'])],
			]),
			prevCollapsedMeals: new Set(['meal-other']),
			refreshedMealId: 'meal-updated',
		})

		expect([...(next.picks.get('meal-updated') ?? [])]).toEqual(['rosemary'])
		expect([...(next.picks.get('meal-other') ?? [])]).toEqual(['pasta'])
		expect(next.collapsedMeals.has('meal-other')).toBe(true)
		expect(next.collapsedMeals.has('meal-updated')).toBe(false)
	})

	test('applies fresh defaults on initial open without refreshedMealId', () => {
		const next = mergeRefreshedWeekState({
			days,
			today: '2026-12-27',
			prevPicks: new Map([['meal-other', new Set()]]),
			prevCollapsedMeals: new Set(['meal-other']),
		})

		expect([...(next.picks.get('meal-other') ?? [])]).toEqual([
			'pasta',
			'garlic',
		])
		expect(next.collapsedMeals.size).toBe(0)
	})
})
