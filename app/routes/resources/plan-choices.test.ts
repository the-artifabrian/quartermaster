import { RouterContextProvider } from 'react-router'
import { expect, test } from 'vitest'
import { prisma } from '#app/utils/db.server.ts'
import { menuTitleKey } from '#app/utils/menu-validation.ts'
import { createSignedInHousehold } from '#tests/db-utils.ts'
import { BASE_URL, getSessionCookieHeader } from '#tests/utils.ts'
import { loader } from './plan-choices.tsx'
import '#tests/setup/db-setup.ts'

const setupHousehold = (name: string) => createSignedInHousehold({ name })

function loaderArgs(request: Request) {
	const path = '/resources/plan-choices'
	return {
		request,
		params: {},
		context: new RouterContextProvider(),
		pattern: path,
		url: new URL(`${BASE_URL}${path}`),
	}
}

test('Plan choices require an authenticated household', async () => {
	const path = '/resources/plan-choices'

	await expect(
		loader(loaderArgs(new Request(`${BASE_URL}${path}`))),
	).rejects.toMatchObject({ status: 302 })
})

test('Plan choices preserve picker metadata, ordering, and Household scope', async () => {
	const owner = await setupHousehold('Plan choice owner')
	const outsider = await setupHousehold('Other Plan household')
	const [appleTart, zucchiniSoup] = await Promise.all([
		prisma.recipe.create({
			data: {
				title: 'Apple Tart',
				userId: owner.userId,
				householdId: owner.householdId,
				totalTime: 75,
				yieldAmount: 8,
				yieldLabel: 'slices',
			},
		}),
		prisma.recipe.create({
			data: {
				title: 'Zucchini Soup',
				userId: owner.userId,
				householdId: owner.householdId,
				totalTime: 30,
				isFavorite: true,
			},
		}),
		prisma.recipe.create({
			data: {
				title: 'Secret Recipe',
				userId: outsider.userId,
				householdId: outsider.householdId,
			},
		}),
	])
	const olderMenu = await prisma.menu.create({
		data: {
			title: 'Older Menu',
			titleKey: menuTitleKey('Older Menu'),
			householdId: owner.householdId,
			updatedAt: new Date('2026-08-01T12:00:00Z'),
			sections: {
				create: {
					order: 0,
					items: {
						create: {
							kind: 'recipe',
							order: 0,
							recipeTitle: 'Archived Recipe',
							scaleMultiplier: 1,
						},
					},
				},
			},
		},
	})
	const recentMenu = await prisma.menu.create({
		data: {
			title: 'Recent Menu',
			titleKey: menuTitleKey('Recent Menu'),
			householdId: owner.householdId,
			updatedAt: new Date('2026-09-01T12:00:00Z'),
			sections: {
				create: {
					order: 0,
					items: {
						create: [
							{
								kind: 'recipe',
								order: 0,
								recipeId: zucchiniSoup.id,
								recipeTitle: zucchiniSoup.title,
								scaleMultiplier: 1,
							},
							{ kind: 'note', order: 1, note: 'Serve outside' },
						],
					},
				},
			},
		},
	})
	await Promise.all([
		prisma.menu.create({
			data: {
				title: 'Blank Draft',
				titleKey: menuTitleKey('Blank Draft'),
				householdId: owner.householdId,
				sections: { create: { order: 0 } },
			},
		}),
		prisma.menu.create({
			data: {
				title: 'Secret Menu',
				titleKey: menuTitleKey('Secret Menu'),
				householdId: outsider.householdId,
				sections: {
					create: {
						order: 0,
						items: { create: { kind: 'note', order: 0, note: 'Hidden' } },
					},
				},
			},
		}),
	])
	const cookie = await getSessionCookieHeader(owner)
	const path = '/resources/plan-choices'

	const result = await loader(
		loaderArgs(new Request(`${BASE_URL}${path}`, { headers: { cookie } })),
	)

	expect(result.init?.headers).toEqual({
		'Cache-Control': 'private, no-store',
	})
	expect(result.data.recipes).toEqual([
		{
			id: appleTart.id,
			title: 'Apple Tart',
			totalTime: 75,
			yieldAmount: 8,
			yieldLabel: 'slices',
			isFavorite: false,
			toTry: false,
			image: null,
			courses: [],
			seasons: [],
			ingredientNames: [],
			onThisWeekPlan: false,
			lastPlannedDate: null,
			sharedIngredients: [],
		},
		{
			id: zucchiniSoup.id,
			title: 'Zucchini Soup',
			totalTime: 30,
			yieldAmount: null,
			yieldLabel: null,
			isFavorite: true,
			toTry: false,
			image: null,
			courses: [],
			seasons: [],
			ingredientNames: [],
			onThisWeekPlan: false,
			lastPlannedDate: null,
			sharedIngredients: [],
		},
	])
	expect(result.data.metadataOptions).toEqual({ course: [], season: [] })
	expect(result.data.menus).toEqual([
		{
			id: recentMenu.id,
			title: 'Recent Menu',
			recipeCount: 1,
			noteCount: 1,
			recipeTitles: ['Zucchini Soup'],
		},
		{
			id: olderMenu.id,
			title: 'Older Menu',
			recipeCount: 1,
			noteCount: 0,
			recipeTitles: ['Archived Recipe'],
		},
	])
})

test('Plan choices compute weekStart cues, course/season metadata, non-heading ingredients, and shared ingredients excluding Staples', async () => {
	const owner = await setupHousehold('Discovery Household')
	const [mainCourse, summerSeason] = await Promise.all([
		prisma.recipeMetadataValue.create({
			data: {
				householdId: owner.householdId,
				dimension: 'course',
				name: 'Main',
				nameKey: 'main',
				sortOrder: 0,
			},
		}),
		prisma.recipeMetadataValue.create({
			data: {
				householdId: owner.householdId,
				dimension: 'season',
				name: 'Summer',
				nameKey: 'summer',
				sortOrder: 0,
			},
		}),
	])
	await prisma.householdIngredient.create({
		data: {
			householdId: owner.householdId,
			displayName: 'olive oil',
			canonicalKey: 'olive oil',
			isStaple: true,
		},
	})
	const planned = await prisma.recipe.create({
		data: {
			title: 'Taco Bowl',
			userId: owner.userId,
			householdId: owner.householdId,
			metadataAssignments: {
				create: [{ valueId: mainCourse.id }, { valueId: summerSeason.id }],
			},
			ingredients: {
				create: [
					{ name: 'Filling', isHeading: true, order: 0 },
					{ name: 'cilantro', order: 1 },
					{ name: 'olive oil', order: 2 },
				],
			},
		},
	})
	const candidate = await prisma.recipe.create({
		data: {
			title: 'Herb Salad',
			userId: owner.userId,
			householdId: owner.householdId,
			toTry: true,
			ingredients: {
				create: [
					{ name: 'Dressing', isHeading: true, order: 0 },
					{ name: 'coriander', order: 1 },
					{ name: 'olive oil', order: 2 },
				],
			},
		},
	})
	const prevPlan = await prisma.mealPlan.create({
		data: {
			householdId: owner.householdId,
			weekStart: new Date('2026-11-02T00:00:00.000Z'),
		},
	})
	await prisma.meal.create({
		data: {
			mealPlanId: prevPlan.id,
			date: new Date('2026-11-05T00:00:00.000Z'),
			order: 0,
			recipeItems: {
				create: {
					order: 0,
					recipeId: candidate.id,
					recipeTitle: candidate.title,
				},
			},
		},
	})
	const currentPlan = await prisma.mealPlan.create({
		data: {
			householdId: owner.householdId,
			weekStart: new Date('2026-11-09T00:00:00.000Z'),
		},
	})
	await prisma.meal.create({
		data: {
			mealPlanId: currentPlan.id,
			date: new Date('2026-11-11T00:00:00.000Z'),
			order: 0,
			recipeItems: {
				create: {
					order: 0,
					recipeId: planned.id,
					recipeTitle: planned.title,
				},
			},
		},
	})
	const cookie = await getSessionCookieHeader(owner)
	const path = '/resources/plan-choices?weekStart=2026-11-09'
	const result = await loader({
		...loaderArgs(new Request(`${BASE_URL}${path}`, { headers: { cookie } })),
		url: new URL(`${BASE_URL}${path}`),
	})

	expect(result.data.weekStart).toBe('2026-11-09')
	expect(result.data.metadataOptions).toEqual({
		course: [{ name: 'Main', nameKey: 'main' }],
		season: [{ name: 'Summer', nameKey: 'summer' }],
	})
	const tacoBowl = result.data.recipes.find((r) => r.id === planned.id)!
	expect(tacoBowl.onThisWeekPlan).toBe(true)
	expect(tacoBowl.lastPlannedDate).toBeNull()
	expect(tacoBowl.courses).toEqual(['main'])
	expect(tacoBowl.seasons).toEqual(['summer'])
	expect(tacoBowl.ingredientNames).toEqual(['cilantro', 'olive oil'])
	expect(tacoBowl.sharedIngredients).toEqual([])

	const herbSalad = result.data.recipes.find((r) => r.id === candidate.id)!
	expect(herbSalad.toTry).toBe(true)
	expect(herbSalad.onThisWeekPlan).toBe(false)
	expect(herbSalad.lastPlannedDate).toBe('2026-11-05')
	expect(herbSalad.ingredientNames).toEqual(['coriander', 'olive oil'])
	expect(herbSalad.sharedIngredients).toEqual(['coriander'])
})

test('Plan choices isolate MealRecipeItem, Staples, and metadata across Households', async () => {
	const owner = await setupHousehold('Isolated owner')
	const outsider = await setupHousehold('Isolated outsider')
	const [ownerRecipe, outsiderRecipe] = await Promise.all([
		prisma.recipe.create({
			data: {
				title: 'Shared Dish',
				userId: owner.userId,
				householdId: owner.householdId,
				ingredients: {
					create: [
						{ name: 'tahini', order: 0 },
						{ name: 'lemon', order: 1 },
					],
				},
			},
		}),
		prisma.recipe.create({
			data: {
				title: 'Outsider Dish',
				userId: outsider.userId,
				householdId: outsider.householdId,
				ingredients: { create: [{ name: 'tahini', order: 0 }] },
			},
		}),
	])
	// Outsider marks tahini as a Staple, adds a custom Course/Season, and plans
	// their dish in both previous and current weeks. Owner has none of those.
	await Promise.all([
		prisma.householdIngredient.create({
			data: {
				householdId: outsider.householdId,
				displayName: 'tahini',
				canonicalKey: 'tahini',
				isStaple: true,
			},
		}),
		prisma.recipeMetadataValue.create({
			data: {
				householdId: outsider.householdId,
				dimension: 'course',
				name: 'Secret Course',
				nameKey: 'secret course',
				sortOrder: 0,
			},
		}),
		prisma.recipeMetadataValue.create({
			data: {
				householdId: outsider.householdId,
				dimension: 'season',
				name: 'Secret Season',
				nameKey: 'secret season',
				sortOrder: 0,
			},
		}),
		prisma.mealPlan.create({
			data: {
				householdId: outsider.householdId,
				weekStart: new Date('2026-11-09T00:00:00.000Z'),
				meals: {
					create: {
						date: new Date('2026-11-10T00:00:00.000Z'),
						order: 0,
						recipeItems: {
							create: {
								order: 0,
								recipeId: outsiderRecipe.id,
								recipeTitle: outsiderRecipe.title,
							},
						},
					},
				},
			},
		}),
	])
	// Owner plans their own recipe last week only.
	await prisma.mealPlan.create({
		data: {
			householdId: owner.householdId,
			weekStart: new Date('2026-11-02T00:00:00.000Z'),
			meals: {
				create: {
					date: new Date('2026-11-03T00:00:00.000Z'),
					order: 0,
					recipeItems: {
						create: {
							order: 0,
							recipeId: ownerRecipe.id,
							recipeTitle: ownerRecipe.title,
						},
					},
				},
			},
		},
	})
	const cookie = await getSessionCookieHeader(owner)
	const path = '/resources/plan-choices?weekStart=2026-11-09'
	const result = await loader({
		...loaderArgs(new Request(`${BASE_URL}${path}`, { headers: { cookie } })),
		url: new URL(`${BASE_URL}${path}`),
	})

	expect(result.data.metadataOptions).toEqual({ course: [], season: [] })
	expect(result.data.recipes).toHaveLength(1)
	const dish = result.data.recipes[0]!
	expect(dish.onThisWeekPlan).toBe(false)
	expect(dish.lastPlannedDate).toBe('2026-11-03')
	expect(dish.sharedIngredients).toEqual([])
})
