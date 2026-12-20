import { describe, expect, test } from 'vitest'
import { prisma } from '#app/utils/db.server.ts'
import { createUser } from '#tests/db-utils.ts'
import { loadMealShoppingDemand } from './meal-shopping.server.ts'
import '#tests/setup/db-setup.ts'

async function seedHousehold() {
	const user = await prisma.user.create({ data: createUser() })
	const household = await prisma.household.create({
		data: {
			name: 'Demand Order Household',
			members: { create: { userId: user.id, role: 'owner' } },
		},
	})
	const plan = await prisma.mealPlan.create({
		data: { householdId: household.id, weekStart: new Date('2026-11-16') },
	})
	const meal = await prisma.meal.create({
		data: { mealPlanId: plan.id, date: new Date('2026-11-17'), order: 0 },
	})
	return { user, household, meal }
}

describe('loadMealShoppingDemand deterministic ordering', () => {
	test('orders recipe ingredients by order asc even when inserted out of sequence', async () => {
		const { user, household, meal } = await seedHousehold()
		const recipe = await prisma.recipe.create({
			data: {
				title: 'Ordered Sauce',
				userId: user.id,
				householdId: household.id,
			},
		})
		// Insert out of order: order=1 first with uncombinable unit, then order=0.
		await prisma.ingredient.create({
			data: {
				recipeId: recipe.id,
				name: 'Olive oil',
				amount: '2',
				unit: 'glug',
				order: 1,
			},
		})
		await prisma.ingredient.create({
			data: {
				recipeId: recipe.id,
				name: 'Olive oil',
				amount: '1',
				unit: 'tbsp',
				order: 0,
			},
		})
		await prisma.mealRecipeItem.create({
			data: {
				mealId: meal.id,
				recipeId: recipe.id,
				recipeTitle: recipe.title,
				scaleMultiplier: 1,
				order: 0,
			},
		})

		const demand = await loadMealShoppingDemand(prisma, { mealIds: [meal.id] })
		const line = demand
			.get(meal.id)
			?.lines.find((l) => l.name.toLowerCase().includes('oil'))
		expect(line?.quantity).toBe('1 tbsp + 2 glug')
	})

	test('respects section order on Menu-snapshot Meals', async () => {
		const { user, household, meal } = await seedHousehold()
		const firstRecipe = await prisma.recipe.create({
			data: {
				title: 'Starter Oil',
				userId: user.id,
				householdId: household.id,
				ingredients: {
					create: [{ name: 'Chili oil', amount: '1', unit: 'tsp', order: 0 }],
				},
			},
		})
		const secondRecipe = await prisma.recipe.create({
			data: {
				title: 'Main Oil',
				userId: user.id,
				householdId: household.id,
				ingredients: {
					create: [
						{ name: 'Chili oil', amount: '2', unit: 'drizzle', order: 0 },
					],
				},
			},
		})
		const sectionLater = await prisma.mealSection.create({
			data: { mealId: meal.id, name: 'Main', order: 1 },
		})
		const sectionFirst = await prisma.mealSection.create({
			data: { mealId: meal.id, name: 'Starter', order: 0 },
		})
		// Both items have order: 0 within their sections, and Main was inserted first.
		await prisma.mealRecipeItem.create({
			data: {
				mealId: meal.id,
				sectionId: sectionLater.id,
				recipeId: secondRecipe.id,
				recipeTitle: secondRecipe.title,
				scaleMultiplier: 1,
				order: 0,
			},
		})
		await prisma.mealRecipeItem.create({
			data: {
				mealId: meal.id,
				sectionId: sectionFirst.id,
				recipeId: firstRecipe.id,
				recipeTitle: firstRecipe.title,
				scaleMultiplier: 1,
				order: 0,
			},
		})

		const demand = await loadMealShoppingDemand(prisma, { mealIds: [meal.id] })
		const line = demand
			.get(meal.id)
			?.lines.find((l) => l.name.toLowerCase().includes('chili oil'))
		expect(line?.quantity).toBe('1 tsp + 2 drizzle')
	})
})
