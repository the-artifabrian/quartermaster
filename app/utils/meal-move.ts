import {
	addDaysUTC,
	formatShortDay,
	parseDate,
	serializeDate,
} from './date.ts'
import { servingWallTime } from './serving-time.ts'

export type MovableMeal = {
	id: string
	dateStr: string
	label: string | null
	servingAt: string | null
	servingTimeZone: string | null
	genericText: string | null
	guestCount: number | null
}

/** True when moving to `targetDateStr` wouldn't change the Meal's day. */
export function isMealMoveNoOp(
	currentDateStr: string,
	targetDateStr: string,
): boolean {
	return !targetDateStr || currentDateStr === targetDateStr
}

/**
 * Builds the `updateMealDetails` form fields needed to move a Meal to
 * `targetDateStr` without wiping its label, serving time, guest count, or
 * text-only description.
 */
export function buildMealMoveFields(
	meal: MovableMeal,
	targetDateStr: string,
): Record<string, string> {
	const fields: Record<string, string> = {
		intent: 'updateMealDetails',
		mealId: meal.id,
		date: targetDateStr,
	}
	if (meal.label) {
		fields.label = meal.label
	}
	if (meal.servingAt && meal.servingTimeZone) {
		fields.time = servingWallTime(
			new Date(meal.servingAt),
			meal.servingTimeZone,
		)
		fields.timeZone = meal.servingTimeZone
	}
	if (meal.guestCount != null) {
		fields.guestCount = String(meal.guestCount)
	}
	if (meal.genericText != null) {
		fields.text = meal.genericText
	}
	return fields
}

/**
 * Toast copy after moving a Meal to another day.
 */
export function formatMoveToastMessage({
	mealName,
	targetDateStr,
	today,
}: {
	mealName: string
	targetDateStr: string
	today: string
}): string {
	const tomorrow = serializeDate(addDaysUTC(parseDate(today), 1))
	const dayLabel =
		targetDateStr === today
			? 'Today'
			: targetDateStr === tomorrow
				? 'Tomorrow'
				: formatShortDay(parseDate(targetDateStr))
	return `Moved ${mealName} to ${dayLabel}`
}
