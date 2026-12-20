import { requireUserWithHousehold } from '#app/utils/household.server.ts'
import { exportHouseholdRecipes } from '#app/utils/recipe-export.server.ts'
import { type Route } from './+types/export-recipes.ts'

export async function loader({ request }: Route.LoaderArgs) {
	const { householdId } = await requireUserWithHousehold(request)
	const { recipes } = await exportHouseholdRecipes(householdId)

	const exportData = {
		exportedAt: new Date().toISOString(),
		recipeCount: recipes.length,
		recipes,
	}

	const date = new Date().toISOString().split('T')[0]

	return new Response(JSON.stringify(exportData, null, 2), {
		headers: {
			'Content-Type': 'application/json',
			'Content-Disposition': `attachment; filename="quartermaster-recipes-${date}.json"`,
		},
	})
}
