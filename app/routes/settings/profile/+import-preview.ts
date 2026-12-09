import { parseImportData } from './+backup-format.ts'

/** What the Import data page lists for a file before it is restored. */
export interface ImportPreview {
	recipes: number
	menus: number
	recipeClassifications: number
	staples: number
	meals: number
	olderPlannedRecipes: number
	shoppingItems: number
	isFullExport: boolean
}

export function getImportPreview(
	jsonData: unknown,
): ImportPreview | { error: string } {
	const result = parseImportData(jsonData)
	if ('error' in result) return result

	const isFullExport = result.type === 'full'
	const fullData = isFullExport ? result.data : null

	const sum = <T>(list: T[] | undefined, count: (item: T) => number) =>
		(list ?? []).reduce((total, item) => total + count(item), 0)
	const mealPlans = fullData?.mealPlans

	return {
		recipes: result.data.recipes.length,
		menus: fullData?.menus?.length ?? 0,
		recipeClassifications: fullData?.recipeMetadataValues?.length ?? 0,
		// Deleting a Staple only unmarks its row, and the export keeps those
		// rows. They restore too, but nobody sees them.
		staples: sum(fullData?.householdIngredients, (row) =>
			row.isStaple ? 1 : 0,
		),
		meals: sum(mealPlans, (plan) => plan.meals?.length ?? 0),
		// A week that has Meals restores only them; its entries are a copy. A
		// week from before Meals has only entries, one per planned Recipe.
		olderPlannedRecipes: sum(mealPlans, (plan) =>
			plan.meals?.length ? 0 : (plan.entries?.length ?? 0),
		),
		shoppingItems: sum(fullData?.shoppingLists, (list) => list.items.length),
		isFullExport,
	}
}
