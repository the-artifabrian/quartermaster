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

export type ShoppingMealContributionAmount = {
	quantity: string | null
	unit: string | null
}

export type ShoppingMealSource = {
	mealId: string
	dateStr: string
	label: string | null
	title: string
	/** All non-empty contribution amounts from this Meal, in order. */
	amounts: ShoppingMealContributionAmount[]
}

function mealLabelDisplay(label: string): string {
	return MEAL_TYPE_LABELS[label as MealType] ?? label
}

function summarizeMealTitle(
	meal: NonNullable<RawMealContribution['meal']>,
): string {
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

function formatSingleAmount({
	quantity,
	unit,
}: ShoppingMealContributionAmount): string | null {
	const text = [quantity?.trim(), unit?.trim()].filter(Boolean).join(' ')
	return text || null
}

/**
 * Formats one or more contribution amounts from the same Meal cleanly.
 */
export function formatShoppingMealAmounts(
	amounts: ReadonlyArray<ShoppingMealContributionAmount>,
): string | null {
	const parts = amounts
		.map(formatSingleAmount)
		.filter((part): part is string => part != null)
	return parts.length > 0 ? parts.join(' + ') : null
}

/**
 * Shapes MealShoppingContribution records into sorted display provenance for a
 * Shopping row. Drops orphan contributions whose Meal has been deleted, and
 * combines multiple contributions from the same Meal in order.
 */
export function buildShoppingMealSources(
	contributions: ReadonlyArray<RawMealContribution>,
): ShoppingMealSource[] {
	const byMealId = new Map<string, ShoppingMealSource>()

	for (const contribution of contributions) {
		if (!contribution.mealId || !contribution.meal) continue

		const amount: ShoppingMealContributionAmount = {
			quantity: contribution.quantity,
			unit: contribution.unit,
		}
		const hasAmount = formatSingleAmount(amount) != null
		const existing = byMealId.get(contribution.meal.id)
		if (existing) {
			if (hasAmount) existing.amounts.push(amount)
			continue
		}

		const rawDate = contribution.meal.date
		const date = typeof rawDate === 'string' ? new Date(rawDate) : rawDate
		byMealId.set(contribution.meal.id, {
			mealId: contribution.meal.id,
			dateStr: serializeDate(date),
			label: contribution.meal.label,
			title: summarizeMealTitle(contribution.meal),
			amounts: hasAmount ? [amount] : [],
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
		source.dateStr === today
			? 'Today'
			: formatShortDay(parseDate(source.dateStr))
	const when = source.label ? `${day} ${mealLabelDisplay(source.label)}` : day
	return `${when} · ${source.title}`
}
