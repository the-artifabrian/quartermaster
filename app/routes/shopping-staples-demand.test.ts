import { RouterContextProvider } from 'react-router'
import { describe, expect, test, vi } from 'vitest'

vi.mock('#app/utils/household-events.server.ts', () => ({
	emitHouseholdEvent: vi.fn(),
}))

import { getWeekStart } from '#app/utils/date.ts'
import { prisma } from '#app/utils/db.server.ts'
import { createSignedInHousehold } from '#tests/db-utils.ts'
import { BASE_URL, getSessionCookieHeader } from '#tests/utils.ts'
import { loader as planPickerLoader } from './resources/shopping-plan.tsx'
import { action as shoppingAction } from './shopping.tsx'
import { action as planAction } from './plan/index.tsx'
import '#tests/setup/db-setup.ts'

const PLAN_ARGS = {
	params: {},
	context: new RouterContextProvider(),
	pattern: '/plan',
	url: new URL(`${BASE_URL}/plan`),
}

const SHOPPING_ARGS = {
	params: {},
	context: new RouterContextProvider(),
	pattern: '/shopping',
	url: new URL(`${BASE_URL}/shopping`),
}

type TestSession = {
	id: string
	userId: string
	householdId: string
}

async function setupHousehold(stapleNames: string[]): Promise<TestSession> {
	const user = await createSignedInHousehold({
		name: 'Staples test household',
	})
	await prisma.householdIngredient.createMany({
		data: stapleNames.map((displayName) => ({
			householdId: user.householdId,
			displayName,
			canonicalKey: displayName.toLowerCase(),
			isStaple: true,
		})),
	})
	return user
}

async function makeRequest(
	session: Pick<TestSession, 'id'>,
	path: string,
	formFields: Record<string, string>,
) {
	const cookie = await getSessionCookieHeader(session)
	return new Request(`${BASE_URL}${path}`, {
		method: 'POST',
		headers: {
			cookie,
			'Content-Type': 'application/x-www-form-urlencoded',
		},
		body: new URLSearchParams(formFields).toString(),
	})
}

async function runShoppingAction(
	session: TestSession,
	formFields: Record<string, string>,
) {
	return shoppingAction({
		request: await makeRequest(session, '/shopping', formFields),
		...SHOPPING_ARGS,
	})
}

async function runPlanAction(
	session: TestSession,
	formFields: Record<string, string>,
) {
	return planAction({
		request: await makeRequest(session, '/plan', formFields),
		...PLAN_ARGS,
	})
}

async function runPlanPickerLoader(session: TestSession) {
	const cookie = await getSessionCookieHeader(session)
	const url = new URL(`${BASE_URL}/resources/shopping-plan`)
	return planPickerLoader({
		request: new Request(url, { headers: { cookie } }),
		params: {},
		context: new RouterContextProvider(),
		pattern: '/resources/shopping-plan',
		url,
	})
}

async function setupRecipe(session: TestSession, title: string) {
	return prisma.recipe.create({
		data: {
			title,
			userId: session.userId,
			householdId: session.householdId,
			ingredients: {
				create: [
					{ name: 'salt', amount: '1', unit: 'tsp', order: 0 },
					{ name: 'chicken', amount: '500', unit: 'g', order: 1 },
					{ name: 'medium/small peaches', amount: '3', order: 2 },
				],
			},
		},
	})
}

async function setupMeal(
	session: TestSession,
	recipe: { id: string; title: string },
) {
	const weekStart = getWeekStart(new Date())
	const mealPlan = await prisma.mealPlan.create({
		data: { householdId: session.householdId, weekStart },
	})
	return prisma.meal.create({
		data: {
			mealPlanId: mealPlan.id,
			date: weekStart,
			order: 0,
			recipeItems: {
				create: {
					order: 0,
					recipeId: recipe.id,
					recipeTitle: recipe.title,
					scaleMultiplier: 1,
				},
			},
		},
	})
}

async function getRows(householdId: string) {
	return prisma.shoppingListItem.findMany({
		where: { list: { householdId } },
		orderBy: { name: 'asc' },
	})
}

describe('household Staple annotation at explicit Shopping actions', () => {
	test('the Plan picker unticks each household\u2019s own Staples', async () => {
		const stocked = await setupHousehold(['chicken'])
		const unstocked = await setupHousehold([])
		const stockedRecipe = await setupRecipe(stocked, 'Chicken supper')
		const unstockedRecipe = await setupRecipe(unstocked, 'Also chicken supper')
		const stockedMeal = await setupMeal(stocked, stockedRecipe)
		const unstockedMeal = await setupMeal(unstocked, unstockedRecipe)

		// Each household's own picker defaults, then the ticked lines.
		for (const [session, meal] of [
			[stocked, stockedMeal],
			[unstocked, unstockedMeal],
		] as const) {
			const choices = await runPlanPickerLoader(session)
			const lines = choices.data.days[0]!.meals[0]!.lines
			await runShoppingAction(session, {
				intent: 'add-from-plan',
				picks: JSON.stringify([
					{
						mealId: meal.id,
						lines: lines
							.filter((line) => line.status === 'needed')
							.map((line) => line.canonicalName),
					},
				]),
			})
		}

		expect((await getRows(stocked.householdId)).map((row) => row.name)).toEqual(
			['medium/small peaches'],
		)
		expect(
			(await getRows(unstocked.householdId)).map((row) => row.name),
		).toEqual(['chicken', 'medium/small peaches'])
		// Neither household saved salt, and neither is asked to untick it every
		// week: the plain-basics heuristic still supplies the picker default.
		expect(
			(await getRows(unstocked.householdId)).every(
				(row) => row.source === 'meal' && !row.checked,
			),
		).toBe(true)
	})

	test('a Staple change leaves an active list untouched until the next picker add', async () => {
		const session = await setupHousehold(['chicken'])
		const recipe = await setupRecipe(session, 'Chicken and peaches')
		const meal = await setupMeal(session, recipe)

		async function addPickerDefaults() {
			const choices = await runPlanPickerLoader(session)
			const lines = choices.data.days[0]!.meals[0]!.lines
			await runShoppingAction(session, {
				intent: 'add-from-plan',
				picks: JSON.stringify([
					{
						mealId: meal.id,
						lines: lines
							.filter((line) => line.status === 'needed')
							.map((line) => line.canonicalName),
					},
				]),
			})
		}

		await addPickerDefaults()
		expect((await getRows(session.householdId)).map((row) => row.name)).toEqual(
			['medium/small peaches'],
		)

		// Removing the Staple: the household no longer assumes it is in.
		await prisma.householdIngredient.update({
			where: {
				householdId_canonicalKey: {
					householdId: session.householdId,
					canonicalKey: 'chicken',
				},
			},
			data: { isStaple: false },
		})
		// Changing the Staples never mutates the current Shopping rows itself.
		expect((await getRows(session.householdId)).map((row) => row.name)).toEqual(
			['medium/small peaches'],
		)

		// The next open of the picker ticks chicken by default; peaches stay
		// unticked as already on the list.
		await addPickerDefaults()
		expect((await getRows(session.householdId)).map((row) => row.name)).toEqual(
			['chicken', 'medium/small peaches'],
		)
	})

	test('Meal refresh applies a later Staple change while preserving a colliding manual row', async () => {
		const session = await setupHousehold([])
		const recipe = await setupRecipe(session, 'Refreshable supper')
		const meal = await setupMeal(session, recipe)
		await runShoppingAction(session, {
			intent: 'add',
			name: 'chicken',
			quantity: '1',
			unit: 'pack',
		})
		await runPlanAction(session, {
			intent: 'addMealToShopping',
			mealId: meal.id,
		})

		const manualChicken = await prisma.shoppingListItem.findFirstOrThrow({
			where: { list: { householdId: session.householdId }, name: 'chicken' },
		})
		expect(manualChicken).toMatchObject({
			source: 'manual',
			quantity: '1',
			unit: 'pack',
		})
		expect(
			await prisma.mealShoppingContribution.count({
				where: { mealId: meal.id, canonicalName: 'chicken' },
			}),
		).toBe(1)

		await prisma.householdIngredient.create({
			data: {
				householdId: session.householdId,
				displayName: 'chicken',
				canonicalKey: 'chicken',
				isStaple: true,
			},
		})
		// The Staples write leaves rows and contributions byte-for-byte
		// present until an explicit update.
		expect(
			await prisma.shoppingListItem.findUniqueOrThrow({
				where: { id: manualChicken.id },
			}),
		).toEqual(manualChicken)
		expect(
			await prisma.mealShoppingContribution.count({
				where: { mealId: meal.id, canonicalName: 'chicken' },
			}),
		).toBe(1)

		await runPlanAction(session, {
			intent: 'refreshMealShopping',
			mealId: meal.id,
		})
		expect(
			await prisma.shoppingListItem.findUniqueOrThrow({
				where: { id: manualChicken.id },
			}),
		).toEqual({
			...manualChicken,
			checkVersion: manualChicken.checkVersion + 1,
		})
		expect(
			await prisma.mealShoppingContribution.count({
				where: { mealId: meal.id, canonicalName: 'chicken' },
			}),
		).toBe(0)

		await prisma.householdIngredient.update({
			where: {
				householdId_canonicalKey: {
					householdId: session.householdId,
					canonicalKey: 'chicken',
				},
			},
			data: { isStaple: false },
		})
		expect(
			await prisma.mealShoppingContribution.count({
				where: { mealId: meal.id, canonicalName: 'chicken' },
			}),
		).toBe(0)

		await runPlanAction(session, {
			intent: 'refreshMealShopping',
			mealId: meal.id,
		})
		expect(
			await prisma.shoppingListItem.findUniqueOrThrow({
				where: { id: manualChicken.id },
			}),
		).toEqual({
			...manualChicken,
			checkVersion: manualChicken.checkVersion + 2,
		})
		expect(
			await prisma.mealShoppingContribution.count({
				where: { mealId: meal.id, canonicalName: 'chicken' },
			}),
		).toBe(1)
	})
})
