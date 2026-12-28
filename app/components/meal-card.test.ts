import { describe, expect, test } from 'vitest'
import { parseDate } from '#app/utils/date.ts'
import { getRollingMoveDays } from './meal-card.tsx'

describe('getRollingMoveDays', () => {
	test('builds 7 rolling days starting from Today with Today/Tomorrow labels', () => {
		const days = getRollingMoveDays({
			today: '2026-12-22',
			currentDateStr: '2026-12-24',
			daysWithMeals: new Set(['2026-12-22', '2026-12-24']),
		})

		expect(days).toHaveLength(7)
		expect(days.map((d) => d.dateStr)).toEqual([
			'2026-12-22',
			'2026-12-23',
			'2026-12-24',
			'2026-12-25',
			'2026-12-26',
			'2026-12-27',
			'2026-12-28',
		])
		expect(days.map((d) => d.label)).toEqual([
			'Today',
			'Tomorrow',
			'Thu 24',
			'Fri 25',
			'Sat 26',
			'Sun 27',
			'Mon 28',
		])
		expect(days.map((d) => d.isCurrent)).toEqual([
			false,
			false,
			true,
			false,
			false,
			false,
			false,
		])
		expect(days.map((d) => d.hasMeals)).toEqual([
			true,
			false,
			true,
			false,
			false,
			false,
			false,
		])
	})

	test('rolls cleanly across month and year boundaries', () => {
		const days = getRollingMoveDays({
			today: '2026-12-29',
			currentDateStr: '2026-12-29',
		})

		expect(days.map((d) => d.dateStr)).toEqual([
			'2026-12-29',
			'2026-12-30',
			'2026-12-31',
			'2027-01-01',
			'2027-01-02',
			'2027-01-03',
			'2027-01-04',
		])
		expect(days[0]?.label).toBe('Today')
		expect(days[0]?.isCurrent).toBe(true)
		expect(days[3]?.label).toBe('Fri 1')
	})

	test('marks no chip current when Meal date is outside the rolling 7 days', () => {
		const days = getRollingMoveDays({
			today: '2026-12-22',
			currentDateStr: '2027-01-15',
		})

		expect(days.every((d) => !d.isCurrent)).toBe(true)
	})

	test('falls back to provided weekDays when today is omitted', () => {
		const fallbackWeekDays = [
			parseDate('2026-11-16'),
			parseDate('2026-11-17'),
			parseDate('2026-11-18'),
		]
		const days = getRollingMoveDays({
			currentDateStr: '2026-11-17',
			fallbackWeekDays,
			daysWithMeals: new Set(['2026-11-16']),
		})

		expect(days).toEqual([
			{
				dateStr: '2026-11-16',
				label: 'Mon 16',
				isCurrent: false,
				hasMeals: true,
			},
			{
				dateStr: '2026-11-17',
				label: 'Tue 17',
				isCurrent: true,
				hasMeals: false,
			},
			{
				dateStr: '2026-11-18',
				label: 'Wed 18',
				isCurrent: false,
				hasMeals: false,
			},
		])
	})

	test('returns empty array when neither today nor fallbackWeekDays is provided', () => {
		expect(getRollingMoveDays({ currentDateStr: '2026-12-22' })).toEqual([])
	})
})
