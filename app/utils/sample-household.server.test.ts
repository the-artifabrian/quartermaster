/**
 * The sample Household builder fills one Household with Recipes, Staples, a
 * Plan for the week of `today` and the Shopping that Plan leads to, through
 * the same writers real use goes through.
 */
import { expect, test } from 'vitest'
import { createOwnHousehold } from '#app/utils/auth.server.ts'
import { addDaysUTC, getWeekStart, parseDate, serializeDate } from './date.ts'
import { prisma } from './db.server.ts'
import { CONTAINER_START } from './ingredient-parser.ts'
import { parseAmount } from './fractions.ts'
import {
	SAMPLE_HOUSEHOLD,
	type SampleHouseholdContent,
} from './sample-household-data.ts'
import { fillSampleHousehold } from './sample-household.server.ts'
import { addMealToShopping } from './shopping-adds.server.ts'
import { combineRowDisplay, demandIdentity } from './shopping-demand.server.ts'
import { UNIT_WORDS } from './units.ts'
import { createUser } from '#tests/db-utils.ts'
import '#tests/setup/db-setup.ts'

// A Thursday, so the week has Meals on both sides of today.
const THURSDAY = '2026-11-26'

async function newHousehold() {
	const user = await prisma.user.create({ data: createUser() })
	const household = await createOwnHousehold(prisma, user)
	return { userId: user.id, householdId: household.id }
}

/** Everything the builder writes, with ids left out so two runs compare. */
async function snapshot(householdId: string) {
	const recipes = await prisma.recipe.findMany({
		where: { householdId },
		orderBy: { title: 'asc' },
		select: {
			title: true,
			isFavorite: true,
			toTry: true,
			activeTime: true,
			totalTime: true,
			yieldAmount: true,
			yieldLabel: true,
			ingredients: {
				orderBy: { order: 'asc' },
				select: { name: true, amount: true, unit: true, notes: true },
			},
			instructions: { orderBy: { order: 'asc' }, select: { content: true } },
			metadataAssignments: {
				select: { value: { select: { dimension: true, name: true } } },
				orderBy: { value: { nameKey: 'asc' } },
			},
		},
	})
	const meals = await prisma.meal.findMany({
		where: { mealPlan: { householdId } },
		orderBy: [{ date: 'asc' }, { order: 'asc' }],
		select: {
			date: true,
			label: true,
			genericText: true,
			completed: true,
			recipeItems: {
				orderBy: { order: 'asc' },
				select: { recipeTitle: true, cooked: true, scaleMultiplier: true },
			},
		},
	})
	const staples = await prisma.householdIngredient.findMany({
		where: { householdId },
		orderBy: { canonicalKey: 'asc' },
		select: { displayName: true, isStaple: true },
	})
	const rows = await prisma.shoppingListItem.findMany({
		where: { list: { householdId } },
		orderBy: [{ name: 'asc' }, { horizon: 'asc' }],
		select: {
			name: true,
			quantity: true,
			unit: true,
			checked: true,
			horizon: true,
			source: true,
			mealContributions: {
				orderBy: { canonicalName: 'asc' },
				select: {
					canonicalName: true,
					quantity: true,
					unit: true,
					meal: { select: { date: true, label: true } },
				},
			},
		},
	})
	const menus = await prisma.menu.findMany({
		where: { householdId },
		orderBy: { title: 'asc' },
		select: {
			title: true,
			titleKey: true,
			description: true,
			sections: {
				orderBy: { order: 'asc' },
				select: {
					name: true,
					order: true,
					items: {
						orderBy: { order: 'asc' },
						select: {
							kind: true,
							order: true,
							note: true,
							recipeTitle: true,
							scaleMultiplier: true,
							recipe: { select: { title: true } },
							shoppingLines: {
								orderBy: { order: 'asc' },
								select: { name: true, quantity: true, unit: true },
							},
						},
					},
				},
			},
		},
	})
	return { recipes, meals, staples, rows, menus }
}

test('a second run on the same day adds nothing', async () => {
	const { userId, householdId } = await newHousehold()
	await fillSampleHousehold(prisma, { userId, householdId, today: THURSDAY })
	const first = await snapshot(householdId)
	await fillSampleHousehold(prisma, { userId, householdId, today: THURSDAY })

	expect(await snapshot(householdId)).toEqual(first)
	expect(first.recipes).toHaveLength(SAMPLE_HOUSEHOLD.recipes.length)
	expect(first.meals).toHaveLength(SAMPLE_HOUSEHOLD.plan.length)
})

test('a run a week later leaves the Plan and Shopping as they were', async () => {
	const { userId, householdId } = await newHousehold()
	await fillSampleHousehold(prisma, { userId, householdId, today: THURSDAY })
	const first = await snapshot(householdId)
	const weekLater = serializeDate(addDaysUTC(parseDate(THURSDAY), 7))
	await fillSampleHousehold(prisma, { userId, householdId, today: weekLater })

	expect(await snapshot(householdId)).toEqual(first)
})

test('a run on Monday and another on Thursday end where a Thursday run does', async () => {
	const clean = await newHousehold()
	await fillSampleHousehold(prisma, { ...clean, today: THURSDAY })

	const twice = await newHousehold()
	await fillSampleHousehold(prisma, { ...twice, today: '2026-11-23' })
	await fillSampleHousehold(prisma, { ...twice, today: THURSDAY })

	expect(await snapshot(twice.householdId)).toEqual(
		await snapshot(clean.householdId),
	)
})

// Fills a Household more than once, so like the weekday test below it gets
// more than the default five seconds on a busy CI runner.
test('running it again finishes a run that stopped partway', async () => {
	const clean = await newHousehold()
	await fillSampleHousehold(prisma, { ...clean, today: THURSDAY })
	const expected = await snapshot(clean.householdId)

	const nothingAfter: SampleHouseholdContent = {
		...SAMPLE_HOUSEHOLD,
		staples: [],
		menus: [],
		plan: [],
		shopping: { manual: [], addThroughDay: -1, boughtThroughDay: -1 },
	}
	// The builder writes Recipes, then Staples, then Menus, then Meals, then
	// Shopping, so these are the places a run can stop.
	const stops: SampleHouseholdContent[] = [
		{ ...nothingAfter, recipes: SAMPLE_HOUSEHOLD.recipes.slice(0, 6) },
		{ ...nothingAfter, recipes: SAMPLE_HOUSEHOLD.recipes },
		// Stopped after three Meals, before any row was checked.
		{
			...SAMPLE_HOUSEHOLD,
			plan: SAMPLE_HOUSEHOLD.plan.slice(0, 3),
			shopping: { ...SAMPLE_HOUSEHOLD.shopping, boughtThroughDay: -1 },
		},
		{
			...SAMPLE_HOUSEHOLD,
			shopping: { ...SAMPLE_HOUSEHOLD.shopping, boughtThroughDay: -1 },
		},
	]
	for (const content of stops) {
		const interrupted = await newHousehold()
		await fillSampleHousehold(prisma, {
			...interrupted,
			today: THURSDAY,
			content,
		})
		await fillSampleHousehold(prisma, { ...interrupted, today: THURSDAY })
		expect(await snapshot(interrupted.householdId)).toEqual(expected)
	}
}, 30_000)

/**
 * Shopping's amounts as the page shows them. A row Add to Shopping made
 * keeps a copy of the first Meal line that fed it, and Update Shopping
 * rewrites that copy with the line of the Meal it updates. The amount shown
 * comes from the Meals and doesn't change, but a row two Meals share can
 * change its name ("red onion" to "red onions"). Real use does the same, so
 * rows are compared by ingredient and amount, not by that name.
 */
async function shoppingAsShown(householdId: string) {
	const { rows } = await snapshot(householdId)
	return rows
		.map((row) => ({
			ingredient: demandIdentity(row.name),
			shown: combineRowDisplay({
				...row,
				contributions: row.mealContributions,
			}),
			checked: row.checked,
			horizon: row.horizon,
			source: row.source,
			mealContributions: row.mealContributions,
		}))
		.sort((a, b) => a.ingredient.localeCompare(b.ingredient))
}

test('Update Shopping on every pre-added Meal changes nothing', async () => {
	const { userId, householdId } = await newHousehold()
	await fillSampleHousehold(prisma, { userId, householdId, today: THURSDAY })
	const before = await shoppingAsShown(householdId)
	const list = await prisma.shoppingList.findUniqueOrThrow({
		where: { householdId },
	})
	const weekStart = getWeekStart(parseDate(THURSDAY))
	const preAddedCutoff = serializeDate(
		addDaysUTC(weekStart, SAMPLE_HOUSEHOLD.shopping.addThroughDay),
	)
	const meals = (
		await prisma.meal.findMany({
			where: { mealPlan: { householdId }, genericText: null },
			select: { id: true, date: true },
		})
	).filter((meal) => serializeDate(meal.date) <= preAddedCutoff)
	expect(meals.length).toBeGreaterThan(0)

	for (const meal of meals) {
		const result = await addMealToShopping(prisma, {
			mealId: meal.id,
			householdId,
			listId: list.id,
			refresh: true,
		})
		expect(result).toMatchObject({
			createdRowCount: 0,
			attachedCount: 0,
			updatedContributionCount: 0,
			removedContributionCount: 0,
			promotedRowCount: 0,
			skippedCheckedNames: [],
		})
	}
	expect(await shoppingAsShown(householdId)).toEqual(before)
})

// Fills a Household seven times, about a second here and several on a busy CI
// runner, so it gets the same allowance as the demo copy tests.
test('every Meal lands in the week of today, cooked only before today, and Shopping is the same whatever the weekday', async () => {
	const monday = parseDate('2026-11-23')
	const shoppingByDay: unknown[] = []
	for (let day = 0; day < 7; day++) {
		const today = serializeDate(addDaysUTC(monday, day))
		const { userId, householdId } = await newHousehold()
		await fillSampleHousehold(prisma, { userId, householdId, today })

		// What the Plan page reads for this week.
		const weekStart = getWeekStart(parseDate(today))
		const plans = await prisma.mealPlan.findMany({
			where: { householdId },
			select: { weekStart: true, meals: { select: { date: true } } },
		})
		expect(plans.map((plan) => serializeDate(plan.weekStart))).toEqual([
			serializeDate(weekStart),
		])

		const { meals, rows } = await snapshot(householdId)
		expect(meals).toHaveLength(SAMPLE_HOUSEHOLD.plan.length)
		for (const meal of meals) {
			const date = serializeDate(meal.date)
			expect(meal.date.getTime()).toBe(parseDate(date).getTime())
			expect(date >= serializeDate(weekStart)).toBe(true)
			expect(date <= serializeDate(addDaysUTC(weekStart, 6))).toBe(true)
			const cooked =
				meal.genericText != null
					? meal.completed
					: meal.recipeItems.every((item) => item.cooked)
			expect({ date, cooked }).toEqual({ date, cooked: date < today })
		}

		// Every unchecked Meal row feeds at least one pre-added Meal after
		// boughtThroughDay (and no Meal after addThroughDay has been added yet).
		const addCutoff = serializeDate(
			addDaysUTC(weekStart, SAMPLE_HOUSEHOLD.shopping.addThroughDay),
		)
		const boughtCutoff = serializeDate(
			addDaysUTC(weekStart, SAMPLE_HOUSEHOLD.shopping.boughtThroughDay),
		)
		for (const row of rows) {
			if (row.source === 'manual') continue
			const days = row.mealContributions.map((c) => serializeDate(c.meal!.date))
			expect(days.every((d) => d <= addCutoff)).toBe(true)
			if (row.checked) continue
			expect({
				row: row.name,
				forUnboughtDay: days.some((d) => d > boughtCutoff),
			}).toEqual({
				row: row.name,
				forUnboughtDay: true,
			})
		}

		const shopping = rows.map(({ mealContributions, ...row }) => ({
			...row,
			mealContributions: mealContributions.map(({ meal, ...rest }) => ({
				...rest,
				weekday: meal ? (meal.date.getUTCDay() + 6) % 7 : null,
				label: meal?.label,
			})),
		}))
		shoppingByDay.push(shopping)
	}
	for (const shopping of shoppingByDay) {
		expect(shopping).toEqual(shoppingByDay[0])
	}
}, 30_000)

test('every Recipe line is read as amount, unit and name', async () => {
	const { userId, householdId } = await newHousehold()
	await fillSampleHousehold(prisma, { userId, householdId, today: THURSDAY })

	const ingredients = await prisma.ingredient.findMany({
		where: { recipe: { householdId }, isHeading: false },
		select: { name: true, amount: true, unit: true },
	})
	const lineCount = SAMPLE_HOUSEHOLD.recipes
		.flatMap((recipe) => recipe.ingredients)
		.filter((line) => typeof line === 'string').length
	expect(ingredients).toHaveLength(lineCount)

	const misread = ingredients.filter(({ name, amount, unit }) => {
		const firstWord = name.split(/\s+/)[0]!.toLowerCase()
		return (
			/^[\d½¼¾⅓⅔]/.test(name) ||
			UNIT_WORDS.has(firstWord) ||
			CONTAINER_START.test(name) ||
			(amount !== null && parseAmount(amount) === null) ||
			(unit !== null && !UNIT_WORDS.has(unit.toLowerCase()))
		)
	})
	expect(misread).toEqual([])
})

test('Staples stay off Shopping, and the start of the week is bought', async () => {
	const { userId, householdId } = await newHousehold()
	await fillSampleHousehold(prisma, { userId, householdId, today: THURSDAY })
	const { staples, rows } = await snapshot(householdId)

	expect(staples.map((staple) => staple.displayName).sort()).toEqual(
		[...SAMPLE_HOUSEHOLD.staples].sort(),
	)
	expect(staples.every((staple) => staple.isStaple)).toBe(true)

	const stapleIds = new Set(SAMPLE_HOUSEHOLD.staples.map(demandIdentity))
	expect(rows.filter((row) => stapleIds.has(demandIdentity(row.name)))).toEqual(
		[],
	)

	// Each Staple is something a sample Recipe uses, so each one keeps a line
	// off Shopping. Written in lowercase, like the suggestions the Staples page
	// offers and the Recipe lines they match.
	const ingredientIds = new Set(
		(
			await prisma.ingredient.findMany({
				where: { recipe: { householdId }, isHeading: false },
				select: { name: true },
			})
		).map((ingredient) => demandIdentity(ingredient.name)),
	)
	expect(
		SAMPLE_HOUSEHOLD.staples.filter(
			(staple) => !ingredientIds.has(demandIdentity(staple)),
		),
	).toEqual([])
	expect(
		SAMPLE_HOUSEHOLD.staples.filter(
			(staple) => staple !== staple.toLowerCase(),
		),
	).toEqual([])

	// Monday is 0. A Meal row is bought when every Meal it feeds is on
	// boughtThroughDay or before.
	const { addThroughDay, boughtThroughDay } = SAMPLE_HOUSEHOLD.shopping
	const weekday = (date: Date) => (date.getUTCDay() + 6) % 7
	const mealRows = rows.filter((row) => row.source !== 'manual')
	for (const row of mealRows) {
		const days = row.mealContributions.map((c) => weekday(c.meal!.date))
		expect(days.length).toBeGreaterThan(0)
		expect(days.every((day) => day <= addThroughDay)).toBe(true)
		expect({ row: row.name, checked: row.checked }).toEqual({
			row: row.name,
			checked: days.every((day) => day <= boughtThroughDay),
		})
	}
	// Both kinds are there: a row only the early Meals need, and one an early
	// and a late pre-added Meal share.
	expect(mealRows.some((row) => row.checked)).toBe(true)
	expect(
		mealRows.some(
			(row) =>
				!row.checked &&
				row.mealContributions.some(
					(c) => weekday(c.meal!.date) <= boughtThroughDay,
				),
		),
	).toBe(true)

	const manualRows = rows.filter((row) => row.source === 'manual')
	expect(
		manualRows.map((row) => [row.name, row.horizon, row.checked]).sort(),
	).toEqual(
		SAMPLE_HOUSEHOLD.shopping.manual
			.map((row) => [row.name, row.horizon, row.checked ?? false])
			.sort(),
	)

	// What the Next shop shows still to buy.
	const toBuy = rows.filter((row) => !row.checked && row.horizon === 'next')
	expect(toBuy.length).toBeGreaterThanOrEqual(8)
	expect(toBuy.length).toBeLessThanOrEqual(12)
	// Bought and still to buy together stay the size of a week's shop.
	expect(rows.length).toBeLessThanOrEqual(70)

	// Meals after addThroughDay (including Sunday) are not pre-added yet, so
	// From Plan immediately offers them as selectable Meals.
	const unaddedRows = mealRows.filter((row) =>
		row.mealContributions.some((c) => weekday(c.meal!.date) > addThroughDay),
	)
	expect(unaddedRows).toEqual([])
	const sundayMeals = await prisma.meal.findMany({
		where: { mealPlan: { householdId }, genericText: null },
		select: { date: true, shoppingContributions: { select: { id: true } } },
	})
	const lateMeals = sundayMeals.filter(
		(meal) => weekday(meal.date) > addThroughDay,
	)
	expect(lateMeals.length).toBeGreaterThanOrEqual(2)
	expect(lateMeals.length).toBeLessThanOrEqual(4)
	expect(
		lateMeals.every((meal) => meal.shoppingContributions.length === 0),
	).toBe(true)
})

test('all 8 sample Recipes are photographed and two are favourites, and the Menu is saved once in a shape the builder loads', async () => {
	const { userId, householdId } = await newHousehold()
	await fillSampleHousehold(prisma, { userId, householdId, today: THURSDAY })
	await fillSampleHousehold(prisma, { userId, householdId, today: THURSDAY })
	const { recipes, menus } = await snapshot(householdId)

	expect(SAMPLE_HOUSEHOLD.recipes).toHaveLength(8)
	expect(
		SAMPLE_HOUSEHOLD.recipes.every((r) => Boolean(r.photo && r.photoAlt)),
	).toBe(true)
	expect(
		recipes.filter((recipe) => recipe.isFavorite).map((r) => r.title),
	).toEqual(['Banana bread', 'Lemon chicken traybake'])
	expect(recipes.filter((recipe) => recipe.toTry).map((r) => r.title)).toEqual([
		'Black bean tacos',
	])

	expect(menus).toEqual([
		{
			title: 'Friday taco night',
			titleKey: 'friday taco night',
			description: SAMPLE_HOUSEHOLD.menus[0]!.description,
			sections: [
				{
					name: null,
					order: 0,
					items: [
						{
							kind: 'recipe',
							order: 0,
							note: null,
							recipeTitle: 'Black bean tacos',
							scaleMultiplier: 1.5,
							recipe: { title: 'Black bean tacos' },
							shoppingLines: [],
						},
						{
							kind: 'recipe',
							order: 1,
							note: null,
							recipeTitle: 'Greek salad',
							scaleMultiplier: 1,
							recipe: { title: 'Greek salad' },
							shoppingLines: [],
						},
						{
							kind: 'note',
							order: 2,
							note: 'Tortilla chips and salsa',
							recipeTitle: null,
							scaleMultiplier: null,
							recipe: null,
							shoppingLines: [
								{ name: 'tortilla chips', quantity: '1', unit: 'bag' },
								{ name: 'salsa', quantity: '1', unit: 'jar' },
							],
						},
					],
				},
			],
		},
	])
})

test('curated sample week schedules Friday taco night as a real Menu snapshot, puts a photo Dinner on every day, and includes convertible imperial/°F Recipe', async () => {
	const { userId, householdId } = await newHousehold()
	await fillSampleHousehold(prisma, { userId, householdId, today: THURSDAY })

	const menu = await prisma.menu.findFirstOrThrow({
		where: { householdId, title: 'Friday taco night' },
		select: { id: true, defaultGuestCount: true },
	})
	expect(menu.defaultGuestCount).toBe(6)

	const fridayMeal = await prisma.meal.findFirstOrThrow({
		where: {
			mealPlan: { householdId },
			sourceMenuId: menu.id,
		},
		select: {
			label: true,
			guestCount: true,
			servingAt: true,
			servingTimeZone: true,
			recipeItems: {
				orderBy: { order: 'asc' },
				select: { recipeTitle: true, scaleMultiplier: true },
			},
			noteItems: {
				select: { text: true },
			},
		},
	})
	expect(fridayMeal.label).toBe('dinner')
	expect(fridayMeal.guestCount).toBe(6)
	expect(fridayMeal.servingAt).not.toBeNull()
	expect(fridayMeal.servingTimeZone).toBe('UTC')
	expect(fridayMeal.recipeItems).toEqual([
		{ recipeTitle: 'Black bean tacos', scaleMultiplier: 1.5 },
		{ recipeTitle: 'Greek salad', scaleMultiplier: 1 },
	])
	expect(fridayMeal.noteItems.map((n) => n.text)).toEqual([
		'Tortilla chips and salsa',
	])

	// Every weekday (0..6) has a photo-bearing Dinner.
	const weekStart = getWeekStart(parseDate(THURSDAY))
	const photoByTitle = new Map(
		SAMPLE_HOUSEHOLD.recipes.map((r) => [r.title, Boolean(r.photo)]),
	)
	const dinners = await prisma.meal.findMany({
		where: { mealPlan: { householdId }, label: 'dinner' },
		select: {
			date: true,
			recipeItems: {
				orderBy: { order: 'asc' },
				select: { recipeTitle: true },
			},
		},
	})
	for (let day = 0; day < 7; day++) {
		const dateStr = serializeDate(addDaysUTC(weekStart, day))
		const dinner = dinners.find((d) => serializeDate(d.date) === dateStr)
		expect(dinner, `day ${day} should have a dinner`).toBeDefined()
		const firstTitle = dinner!.recipeItems[0]?.recipeTitle
		expect(
			firstTitle && photoByTitle.get(firstTitle),
			`day ${day} dinner "${firstTitle}" should have a photo`,
		).toBe(true)
	}

	// Banana bread uses imperial units and °F temperatures for the Metric toggle.
	const bananaBread = SAMPLE_HOUSEHOLD.recipes.find(
		(r) => r.title === 'Banana bread',
	)
	expect(
		bananaBread?.ingredients.some(
			(l) => typeof l === 'string' && l.includes('cup'),
		),
	).toBe(true)
	expect(
		bananaBread?.ingredients.some(
			(l) => typeof l === 'string' && l.includes('oz'),
		),
	).toBe(true)
	expect(bananaBread?.steps.some((s) => s.includes('°F'))).toBe(true)
})
