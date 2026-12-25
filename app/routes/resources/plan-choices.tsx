import { data } from 'react-router'
import { getWeekStart, parseDate, serializeDate } from '#app/utils/date.ts'
import { prisma } from '#app/utils/db.server.ts'
import { requireUserWithHousehold } from '#app/utils/household.server.ts'
import { getCanonicalIngredientName } from '#app/utils/ingredient-identity.server.ts'
import {
	computeRecipePlanMetadata,
	computeSharedIngredients,
} from '#app/utils/plan-discovery.ts'
import { getRequestToday } from '#app/utils/today.server.ts'
import { type Route } from './+types/plan-choices.ts'

function parseWeekStartParam(raw: string | null): string | null {
	if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null
	const parsed = parseDate(raw)
	if (Number.isNaN(parsed.getTime()) || serializeDate(parsed) !== raw) {
		return null
	}
	return serializeDate(getWeekStart(parsed))
}

export async function loader({ request }: Route.LoaderArgs) {
	const { householdId } = await requireUserWithHousehold(request)
	const url = new URL(request.url)
	const weekStartStr =
		parseWeekStartParam(url.searchParams.get('weekStart')) ??
		serializeDate(getWeekStart(parseDate(getRequestToday(request))))

	const [rawRecipes, menuChoices, mealItems, staples, rawMetadata] =
		await Promise.all([
			prisma.recipe.findMany({
				where: { householdId },
				orderBy: { title: 'asc' },
				select: {
					id: true,
					title: true,
					totalTime: true,
					yieldAmount: true,
					yieldLabel: true,
					isFavorite: true,
					toTry: true,
					image: { select: { objectKey: true } },
					ingredients: {
						where: { isHeading: false },
						orderBy: { order: 'asc' },
						select: { name: true },
					},
					metadataAssignments: {
						select: {
							value: {
								select: { dimension: true, nameKey: true },
							},
						},
					},
				},
			}),
			prisma.menu.findMany({
				where: {
					householdId,
					// Blank drafts have nothing the planner can copy.
					sections: { some: { items: { some: {} } } },
				},
				orderBy: { updatedAt: 'desc' },
				select: {
					id: true,
					title: true,
					sections: {
						orderBy: { order: 'asc' },
						select: {
							items: {
								orderBy: { order: 'asc' },
								select: {
									kind: true,
									recipeTitle: true,
									recipe: { select: { title: true } },
								},
							},
						},
					},
				},
			}),
			prisma.mealRecipeItem.findMany({
				where: {
					recipeId: { not: null },
					meal: { mealPlan: { householdId } },
				},
				select: {
					recipeId: true,
					meal: { select: { date: true } },
				},
			}),
			prisma.householdIngredient.findMany({
				where: { householdId, isStaple: true },
				select: { displayName: true },
			}),
			prisma.recipeMetadataValue.findMany({
				where: { householdId, dimension: { in: ['course', 'season'] } },
				orderBy: [{ dimension: 'asc' }, { sortOrder: 'asc' }, { name: 'asc' }],
				select: { dimension: true, name: true, nameKey: true },
			}),
		])

	const planMetadata = computeRecipePlanMetadata(
		mealItems.map((item) => ({
			recipeId: item.recipeId,
			date: item.meal.date,
		})),
		weekStartStr,
	)
	const plannedRecipeIds = new Set<string>()
	for (const [recipeId, meta] of planMetadata) {
		if (meta.onThisWeekPlan) plannedRecipeIds.add(recipeId)
	}

	const recipeIngredientInputs = rawRecipes.map((recipe) => ({
		id: recipe.id,
		ingredientNames: recipe.ingredients.map((ing) => ing.name),
	}))
	const sharedByRecipeId = computeSharedIngredients(
		recipeIngredientInputs,
		plannedRecipeIds,
		staples.map((staple) => staple.displayName),
		{ normalizeKey: getCanonicalIngredientName },
	)

	const recipes = rawRecipes.map((recipe) => {
		const meta = planMetadata.get(recipe.id)
		const shared = sharedByRecipeId.get(recipe.id)
		const courses: string[] = []
		const seasons: string[] = []
		for (const assignment of recipe.metadataAssignments) {
			if (assignment.value.dimension === 'course') {
				courses.push(assignment.value.nameKey)
			} else if (assignment.value.dimension === 'season') {
				seasons.push(assignment.value.nameKey)
			}
		}
		return {
			id: recipe.id,
			title: recipe.title,
			totalTime: recipe.totalTime,
			yieldAmount: recipe.yieldAmount,
			yieldLabel: recipe.yieldLabel,
			isFavorite: recipe.isFavorite,
			toTry: recipe.toTry,
			image: recipe.image,
			courses,
			seasons,
			ingredientNames: recipe.ingredients.map((ing) => ing.name),
			onThisWeekPlan: meta?.onThisWeekPlan ?? false,
			lastPlannedDate: meta?.lastPlannedDate ?? null,
			sharedIngredients: shared?.sharedIngredients ?? [],
			sharedIngredientScore: shared?.sharedIngredientScore ?? 0,
		}
	})

	const metadataOptions = {
		course: rawMetadata
			.filter((option) => option.dimension === 'course')
			.map(({ name, nameKey }) => ({ name, nameKey })),
		season: rawMetadata
			.filter((option) => option.dimension === 'season')
			.map(({ name, nameKey }) => ({ name, nameKey })),
	}

	const menus = menuChoices.map((menu) => {
		const items = menu.sections.flatMap((section) => section.items)
		const recipeItems = items.filter((item) => item.kind === 'recipe')
		return {
			id: menu.id,
			title: menu.title,
			recipeCount: recipeItems.length,
			noteCount: items.length - recipeItems.length,
			recipeTitles: recipeItems.flatMap((item) => {
				const title = item.recipe?.title ?? item.recipeTitle
				return title ? [title] : []
			}),
		}
	})

	return data(
		{ recipes, menus, metadataOptions, weekStart: weekStartStr },
		{ headers: { 'Cache-Control': 'private, no-store' } },
	)
}
