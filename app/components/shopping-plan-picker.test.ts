import { describe, expect, test } from 'vitest'
import {
	formatChangedLineUpdateToast,
	formatFromPlanCtaLabel,
} from './shopping-plan-picker.tsx'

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
