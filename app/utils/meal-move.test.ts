import { describe, expect, test } from 'vitest'
import {
	buildMealMoveFields,
	formatMoveToastMessage,
	isMealMoveNoOp,
} from './meal-move.ts'

const baseMeal = {
	id: 'meal-1',
	dateStr: '2026-12-22',
	label: null as string | null,
	servingAt: null as string | null,
	servingTimeZone: null as string | null,
	genericText: null as string | null,
	guestCount: null as number | null,
}

describe('meal-move', () => {
	test('detects a no-op move when target date matches the Meal date', () => {
		expect(isMealMoveNoOp(baseMeal.dateStr, '2026-12-22')).toBe(true)
		expect(isMealMoveNoOp(baseMeal.dateStr, '2026-12-23')).toBe(false)
		expect(isMealMoveNoOp(baseMeal.dateStr, '')).toBe(true)
	})

	test('preserves label when building updateMealDetails fields', () => {
		const fields = buildMealMoveFields(
			{ ...baseMeal, label: 'dinner' },
			'2026-12-24',
		)
		expect(fields.intent).toBe('updateMealDetails')
		expect(fields.mealId).toBe('meal-1')
		expect(fields.date).toBe('2026-12-24')
		expect(fields.label).toBe('dinner')
	})

	test('preserves serving wall time and stored timezone when moving', () => {
		// 2026-12-22 18:30 in Europe/Bucharest (UTC+2 in winter) = 16:30 UTC
		const fields = buildMealMoveFields(
			{
				...baseMeal,
				servingAt: '2026-12-22T16:30:00.000Z',
				servingTimeZone: 'Europe/Bucharest',
			},
			'2026-12-25',
		)
		expect(fields.date).toBe('2026-12-25')
		expect(fields.time).toBe('18:30')
		expect(fields.timeZone).toBe('Europe/Bucharest')
	})

	test('omits time when Meal has no servingAt', () => {
		const fields = buildMealMoveFields(baseMeal, '2026-12-25')
		expect(fields.time).toBeUndefined()
		expect(fields.timeZone).toBeUndefined()
	})

	test('preserves guestCount when set and omits it when null', () => {
		expect(
			buildMealMoveFields({ ...baseMeal, guestCount: 6 }, '2026-12-25')
				.guestCount,
		).toBe('6')
		expect(
			buildMealMoveFields({ ...baseMeal, guestCount: null }, '2026-12-25')
				.guestCount,
		).toBeUndefined()
	})

	test('preserves genericText only for text-only Meals', () => {
		expect(
			buildMealMoveFields(
				{ ...baseMeal, genericText: 'Leftovers' },
				'2026-12-25',
			).text,
		).toBe('Leftovers')
		expect(buildMealMoveFields(baseMeal, '2026-12-25').text).toBeUndefined()
	})

	test('formats clear move toast messages for recipes, text meals, labels, and unnamed multi-recipe meals', () => {
		expect(
			formatMoveToastMessage({
				mealName: 'Roast Chicken',
				targetDateStr: '2026-12-22',
				today: '2026-12-22',
			}),
		).toBe('Moved Roast Chicken to Today')
		expect(
			formatMoveToastMessage({
				mealName: 'Leftovers',
				targetDateStr: '2026-12-23',
				today: '2026-12-22',
			}),
		).toBe('Moved Leftovers to Tomorrow')
		expect(
			formatMoveToastMessage({
				mealName: 'Dinner',
				targetDateStr: '2026-12-25',
				today: '2026-12-22',
			}),
		).toBe('Moved Dinner to Fri 25')
		expect(
			formatMoveToastMessage({
				mealName: 'the Meal',
				targetDateStr: '2026-12-28',
				today: '2026-12-22',
			}),
		).toBe('Moved the Meal to Mon 28')
	})

	test('undo fields restore the previous date with identical preserved metadata', () => {
		const meal = {
			...baseMeal,
			dateStr: '2026-12-22',
			label: 'dinner',
			servingAt: '2026-12-22T17:00:00.000Z',
			servingTimeZone: 'UTC',
			guestCount: 4,
		}
		const moveForward = buildMealMoveFields(meal, '2026-12-26')
		const moveUndo = buildMealMoveFields(meal, meal.dateStr)

		expect(moveForward.date).toBe('2026-12-26')
		expect(moveUndo).toEqual({ ...moveForward, date: '2026-12-22' })
	})
})
