import { prisma } from './db.server.ts'

export async function exportHouseholdRecipes(householdId: string) {
	const recipes = await prisma.recipe.findMany({
		where: { householdId },
		select: {
			id: true,
			title: true,
			description: true,
			activeTime: true,
			totalTime: true,
			yieldAmount: true,
			yieldLabel: true,
			isFavorite: true,
			toTry: true,
			sourceUrl: true,
			rawText: true,
			notes: true,
			copiedFromRecipeId: true,
			ingredients: {
				select: {
					name: true,
					amount: true,
					unit: true,
					notes: true,
					isHeading: true,
					linkedRecipeId: true,
				},
				orderBy: { order: 'asc' },
			},
			instructions: {
				select: { content: true },
				orderBy: { order: 'asc' },
			},
			image: { select: { objectKey: true, altText: true } },
			metadataAssignments: {
				select: {
					value: {
						select: {
							dimension: true,
							name: true,
							nameKey: true,
							sortOrder: true,
						},
					},
				},
				orderBy: { valueId: 'asc' },
			},
		},
		orderBy: { title: 'asc' },
	})

	// Export-local reference keys: import restores sub-Recipe and Menu Recipe
	// references by key, never database ids, so renamed Recipes still reconnect.
	const recipeRefById = new Map(
		recipes.map((recipe, index) => [recipe.id, `r${index + 1}`]),
	)

	const serializedRecipes = recipes.map((recipe) => ({
		ref: recipeRefById.get(recipe.id)!,
		title: recipe.title,
		description: recipe.description,
		activeTime: recipe.activeTime,
		totalTime: recipe.totalTime,
		yieldAmount: recipe.yieldAmount,
		yieldLabel: recipe.yieldLabel,
		isFavorite: recipe.isFavorite,
		toTry: recipe.toTry,
		sourceUrl: recipe.sourceUrl,
		rawText: recipe.rawText,
		notes: recipe.notes,
		copiedFromRecipeId: recipe.copiedFromRecipeId,
		metadataValues: recipe.metadataAssignments.map(
			(assignment) => assignment.value,
		),
		ingredients: recipe.ingredients.map((ing) => ({
			name: ing.name,
			amount: ing.amount,
			unit: ing.unit,
			notes: ing.notes,
			isHeading: ing.isHeading,
			linkedRecipeRef:
				(ing.linkedRecipeId && recipeRefById.get(ing.linkedRecipeId)) || null,
		})),
		instructions: recipe.instructions.map((inst) => inst.content),
		image: recipe.image
			? {
					url: `/resources/images?objectKey=${encodeURIComponent(recipe.image.objectKey)}`,
					altText: recipe.image.altText,
				}
			: null,
	}))

	return { recipes: serializedRecipes, recipeRefById }
}
