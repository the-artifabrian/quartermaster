import {
	formatShortDay,
	MEAL_TYPE_LABELS,
	type MealType,
	parseDate,
	serializeDate,
} from './date.ts'

export type RawMealContribution = {
	mealId: string | null
	quantity: string | null
	unit: string | null
	meal: {
		id: string
		date: Date | string
		label: string | null
		sourceMenu: { title: string } | null
		recipeItems: Array<{ recipeTitle: string }>
	} | null
}

export type ShoppingMealSource = {
	mealId: string
	dateStr: string
	label: string | null
	title: string
	quantity: string | null
	unit: string | null
}

function mealLabelDisplay(label: string): string {
	return MEAL_TYPE_LABELS[label as MealType] ?? label
}

function summarizeMealTitle(meal: NonNullable<RawMealContribution['meal']>): string {
	const menuTitle = meal.sourceMenu?.title.trim()
	if (menuTitle) return menuTitle

	const recipeTitles = [
		...new Set(
			meal.recipeItems
				.map((item) => item.recipeTitle.trim())
				.filter((title) => title.length > 0),
		),
	]
	if (recipeTitles.length === 1) return recipeTitles[0]!
	if (recipeTitles.length === 2) return `${recipeTitles[0]}, ${recipeTitles[1]}`
	if (recipeTitles.length > 2) {
		return `${recipeTitles[0]}, ${recipeTitles[1]} +${recipeTitles.length - 2}`
	}

	return meal.label ? mealLabelDisplay(meal.label) : 'Planned Meal'
}

/**
 * Shapes MealShoppingContribution records into sorted display provenance for a
 * Shopping row. Drops orphan contributions whose Meal has been deleted.
 */
export function buildShoppingMealSources(
	contributions: ReadonlyArray<RawMealContribution>,
): ShoppingMealSource[] {
	const byMealId = new Map<string, ShoppingMealSource>()

	for (const contribution of contributions) {
		if (!contribution.mealId || !contribution.meal) continue
		if (byMealId.has(contribution.meal.id)) continue

		const rawDate = contribution.meal.date
		const date = typeof rawDate === 'string' ? new Date(rawDate) : rawDate
		byMealId.set(contribution.meal.id, {
			mealId: contribution.meal.id,
			dateStr: serializeDate(date),
			label: contribution.meal.label,
			title: summarizeMealTitle(contribution.meal),
			quantity: contribution.quantity,
			unit: contribution.unit,
		})
	}

	return [...byMealId.values()].sort(
		(a, b) =>
			a.dateStr.localeCompare(b.dateStr) ||
			a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }),
	)
}

/**
 * Formats one provenance line for a Shopping item's menu or edit sheet.
 */
export function formatShoppingMealSource(
	source: ShoppingMealSource,
	today: string,
): string {
	const day =
		source.dateStr === today ? 'Today' : formatShortDay(parseDate(source.dateStr))
	const when = source.label ? `${day} ${mealLabelDisplay(source.label)}` : day
	return `${when} · ${source.title}`
}
