import { addDaysUTC, getWeekStart, serializeDate } from '#app/utils/date.ts'
import { prisma } from '#app/utils/db.server.ts'
import { formatLastPlannedDate } from '#app/utils/plan-discovery.ts'
import {
	browserToday,
	expect,
	hydrated,
	test,
} from '#tests/playwright-utils.ts'

test('marking a Recipe To try works from detail, filters Recipes, and clears when its Meal is marked cooked', async ({
	page,
	login,
}) => {
	const user = await login()
	const recipe = await prisma.recipe.create({
		data: {
			title: 'Crispy Tofu Bowl',
			totalTime: 25,
			userId: user.id,
			householdId: user.householdId,
			ingredients: {
				create: [{ name: 'firm tofu', order: 0 }],
			},
			instructions: {
				create: [{ content: 'Crisp the tofu.', order: 0 }],
			},
		},
	})
	await prisma.recipe.create({
		data: {
			title: 'Plain Rice',
			totalTime: 20,
			userId: user.id,
			householdId: user.householdId,
		},
	})

	await page.goto(`/recipes/${recipe.id}`)
	const toTryButton = page.getByRole('button', { name: 'Add to To try' })
	await hydrated(toTryButton)
	await toTryButton.click()
	await expect(
		page.getByRole('button', { name: 'Remove from To try' }),
	).toBeVisible()
	await expect
		.poll(
			async () =>
				(
					await prisma.recipe.findUniqueOrThrow({
						where: { id: recipe.id },
						select: { toTry: true },
					})
				).toTry,
		)
		.toBe(true)

	// Filter Recipes by To try
	await page.goto('/recipes')
	const toTryChip = page.getByRole('button', { name: 'Show To try only' })
	await hydrated(toTryChip)
	await toTryChip.click()
	await expect(page).toHaveURL(/toTry=true/)
	await expect(page.getByText('Crispy Tofu Bowl')).toBeVisible()
	await expect(page.getByText('Plain Rice')).toHaveCount(0)
	await expect(
		page.getByRole('link', { name: /Crispy Tofu Bowl/ }),
	).toContainText('To try')

	// Add to Plan and mark cooked → auto-clears To try
	const today = browserToday()
	const weekStart = getWeekStart(today)
	const plan = await prisma.mealPlan.create({
		data: { householdId: user.householdId, weekStart },
	})
	await prisma.meal.create({
		data: {
			mealPlanId: plan.id,
			date: today,
			order: 0,
			label: 'dinner',
			recipeItems: {
				create: {
					order: 0,
					recipeId: recipe.id,
					recipeTitle: recipe.title,
				},
			},
		},
	})
	await page.goto(`/plan?weekStart=${serializeDate(weekStart)}`)
	const cookButton = page
		.getByTestId('desktop-plan')
		.getByRole('button', { name: /Mark Crispy Tofu Bowl cooked/i })
	await hydrated(cookButton)
	await cookButton.click()

	await expect
		.poll(async () => {
			const updated = await prisma.recipe.findUniqueOrThrow({
				where: { id: recipe.id },
				select: { toTry: true },
			})
			return updated.toTry
		})
		.toBe(false)

	// Unmark cooked must NOT turn To try back on
	const uncookButton = page
		.getByTestId('desktop-plan')
		.getByRole('button', { name: /Mark Crispy Tofu Bowl not cooked/i })
	await hydrated(uncookButton)
	await uncookButton.click()
	await expect(
		page
			.getByTestId('desktop-plan')
			.getByRole('button', { name: /Mark Crispy Tofu Bowl cooked/i }),
	).toBeVisible()
	await expect
		.poll(
			async () =>
				(
					await prisma.recipe.findUniqueOrThrow({
						where: { id: recipe.id },
						select: { toTry: true },
					})
				).toTry,
		)
		.toBe(false)

	// No longer shows in Recipes?toTry=true, and empty copy omits time hint
	await page.goto('/recipes?toTry=true')
	await expect(page.getByText('No Recipes match these filters')).toBeVisible()
	await expect(page.getByText('Turn To try off.')).toBeVisible()
})

test('New/Edit and Import omit the To try checkbox while preserving existing To try on Edit', async ({
	page,
	login,
}) => {
	const user = await login()

	// New Recipe has no To try checkbox and defaults to false
	await page.goto('/recipes/new')
	await expect(page.getByLabel('To try')).toHaveCount(0)
	await page.getByLabel('Title').fill('Miso Butter Pasta')
	await page.getByPlaceholder('Ingredient name').fill('pasta')
	await page.getByPlaceholder('Step 1').fill('Boil pasta.')
	await page.getByRole('button', { name: 'Save', exact: true }).click()
	await expect(
		page.getByRole('heading', { name: 'Miso Butter Pasta' }),
	).toBeVisible()
	const created = await prisma.recipe.findFirstOrThrow({
		where: { householdId: user.householdId, title: 'Miso Butter Pasta' },
		select: { id: true, toTry: true },
	})
	expect(created.toTry).toBe(false)

	// Edit Recipe preserves existing toTry: true when saved without a checkbox
	await prisma.recipe.update({
		where: { id: created.id },
		data: { toTry: true },
	})
	await page.goto(`/recipes/${created.id}/edit`)
	await expect(page.getByLabel('To try')).toHaveCount(0)
	await page.getByRole('button', { name: 'Save', exact: true }).click()
	await expect(
		page.getByRole('heading', { name: 'Miso Butter Pasta' }),
	).toBeVisible()
	expect(
		(
			await prisma.recipe.findUniqueOrThrow({
				where: { id: created.id },
				select: { toTry: true },
			})
		).toTry,
	).toBe(true)

	// Import from text has no To try checkbox and defaults to false
	await page.goto('/recipes/import')
	await expect(page.getByLabel('To try')).toHaveCount(0)
	const textTab = page.getByRole('tab', { name: 'From text' })
	await hydrated(textTab)
	await textTab.click()
	await expect(page.getByLabel('To try')).toHaveCount(0)
	await page
		.getByLabel('Recipe text')
		.fill(
			[
				'Shakshuka',
				'',
				'Ingredients',
				'4 eggs',
				'1 can tomatoes',
				'',
				'Instructions',
				'1. Simmer tomatoes and poach eggs.',
			].join('\n'),
		)
	await page.getByRole('button', { name: 'Import' }).click()
	await expect(page.getByRole('heading', { name: 'Shakshuka' })).toBeVisible()
	const imported = await prisma.recipe.findFirstOrThrow({
		where: { householdId: user.householdId, title: 'Shakshuka' },
		select: { toTry: true },
	})
	expect(imported.toTry).toBe(false)
})

test('Plan Add Meal supports To try, time, course, season, ingredient search, and factual cues excluding Staples', async ({
	page,
	login,
}) => {
	const user = await login()
	const mainCourse = await prisma.recipeMetadataValue.upsert({
		where: {
			householdId_dimension_nameKey: {
				householdId: user.householdId,
				dimension: 'course',
				nameKey: 'main',
			},
		},
		create: {
			householdId: user.householdId,
			dimension: 'course',
			name: 'Main',
			nameKey: 'main',
			sortOrder: 0,
		},
		update: {},
	})
	const summerSeason = await prisma.recipeMetadataValue.upsert({
		where: {
			householdId_dimension_nameKey: {
				householdId: user.householdId,
				dimension: 'season',
				nameKey: 'summer',
			},
		},
		create: {
			householdId: user.householdId,
			dimension: 'season',
			name: 'Summer',
			nameKey: 'summer',
			sortOrder: 0,
		},
		update: {},
	})
	await prisma.householdIngredient.create({
		data: {
			householdId: user.householdId,
			displayName: 'olive oil',
			canonicalKey: 'olive oil',
			isStaple: true,
		},
	})

	const plannedRecipe = await prisma.recipe.create({
		data: {
			title: 'Herb Taco Bowl',
			totalTime: 25,
			userId: user.id,
			householdId: user.householdId,
			metadataAssignments: {
				create: [{ valueId: mainCourse.id }, { valueId: summerSeason.id }],
			},
			ingredients: {
				create: [
					{ name: 'Topping', isHeading: true, order: 0 },
					{ name: 'cilantro', order: 1 },
					{ name: 'olive oil', order: 2 },
				],
			},
		},
	})
	const sharedRecipe = await prisma.recipe.create({
		data: {
			title: 'Avocado Salsa',
			totalTime: 15,
			toTry: true,
			userId: user.id,
			householdId: user.householdId,
			metadataAssignments: {
				create: [{ valueId: summerSeason.id }],
			},
			ingredients: {
				create: [
					{ name: 'coriander', order: 0 },
					{ name: 'olive oil', order: 1 },
					{ name: 'lime', order: 2 },
				],
			},
		},
	})
	await prisma.recipe.create({
		data: {
			title: 'Slow Winter Stew',
			totalTime: 120,
			userId: user.id,
			householdId: user.householdId,
			metadataAssignments: {
				create: [{ valueId: mainCourse.id }],
			},
			ingredients: {
				create: [{ name: 'olive oil', order: 0 }],
			},
		},
	})

	const today = browserToday()
	const weekStart = getWeekStart(today)
	const prevWeekStart = addDaysUTC(weekStart, -7)
	const prevPlannedDate = addDaysUTC(prevWeekStart, 2)
	const prevMealPlan = await prisma.mealPlan.create({
		data: { householdId: user.householdId, weekStart: prevWeekStart },
	})
	await prisma.meal.create({
		data: {
			mealPlanId: prevMealPlan.id,
			date: prevPlannedDate,
			order: 0,
			recipeItems: {
				create: {
					order: 0,
					recipeId: sharedRecipe.id,
					recipeTitle: sharedRecipe.title,
				},
			},
		},
	})
	const currentPlan = await prisma.mealPlan.create({
		data: { householdId: user.householdId, weekStart },
	})
	await prisma.meal.create({
		data: {
			mealPlanId: currentPlan.id,
			date: today,
			order: 0,
			recipeItems: {
				create: {
					order: 0,
					recipeId: plannedRecipe.id,
					recipeTitle: plannedRecipe.title,
				},
			},
		},
	})

	await page.goto(`/plan?weekStart=${serializeDate(weekStart)}`)
	const desktop = page.getByTestId('desktop-plan')
	const addButton = desktop
		.getByRole('button', { name: /^Add Meal to/ })
		.first()
	await hydrated(addButton)
	await addButton.click()

	const search = desktop.getByPlaceholder('Search Recipes and Menus…')
	await expect(search).toBeVisible()
	const picker = search.locator(
		'xpath=ancestor::div[contains(@class,"space-y-2")][1]',
	)

	// Factual cues are capped to at most 1 highest-priority cue:
	// Matches > On this week's Plan > Shares <1 ingredient> > Last planned.
	await expect(
		picker.getByRole('button', { name: /Herb Taco Bowl/ }),
	).toContainText('On this week’s Plan')
	const expectedLastPlanned = formatLastPlannedDate(
		serializeDate(prevPlannedDate),
		serializeDate(weekStart),
	)
	const salsaOption = picker.getByRole('button', { name: /Avocado Salsa/ })
	await expect(salsaOption).toContainText('Shares coriander')
	await expect(salsaOption).not.toContainText(
		`Last planned ${expectedLastPlanned}`,
	)
	await expect(salsaOption).not.toContainText('olive oil')
	await expect(
		picker.getByRole('button', { name: /Slow Winter Stew/ }),
	).not.toContainText('olive oil')

	// Discovery filters start collapsed behind the inline Toggle filters button.
	await expect(
		picker.getByRole('button', { name: 'To try', exact: true }),
	).toHaveCount(0)
	const toggleFilters = picker.getByRole('button', { name: /^Toggle filters/ })
	await expect(toggleFilters).toHaveAttribute('aria-expanded', 'false')
	await expect(toggleFilters).toHaveAccessibleName('Toggle filters')
	await toggleFilters.click()
	await expect(toggleFilters).toHaveAttribute('aria-expanded', 'true')

	// Filter by To try
	const toTryChip = picker.getByRole('button', { name: 'To try', exact: true })
	await toTryChip.click()
	await expect(salsaOption).toBeVisible()
	await expect(
		picker.getByRole('button', { name: /Slow Winter Stew/ }),
	).toHaveCount(0)
	await expect(toggleFilters).toHaveText('1')
	await expect(toggleFilters).toHaveAccessibleName('Toggle filters (1 active)')

	// Filter by ≤ 30 min alongside To try, verify badge + summary persist when collapsed, and Clear resets both + restores focus.
	await picker.getByRole('button', { name: '≤ 30 min' }).click()
	await expect(toggleFilters).toHaveText('2')
	await expect(toggleFilters).toHaveAccessibleName('Toggle filters (2 active)')
	await toggleFilters.click()
	await expect(toggleFilters).toHaveAttribute('aria-expanded', 'false')
	await expect(toggleFilters).toHaveText('2')
	await expect(picker.getByText('To try · ≤ 30 min')).toBeVisible()
	await expect(
		picker.getByRole('button', { name: /Slow Winter Stew/ }),
	).toHaveCount(0)
	await toggleFilters.click()
	await picker.getByRole('button', { name: 'Clear', exact: true }).click()
	await expect(toggleFilters).toBeFocused()
	await expect(toggleFilters).toHaveText('')
	await expect(toggleFilters).toHaveAccessibleName('Toggle filters')
	await expect(
		picker.getByRole('button', { name: /Slow Winter Stew/ }),
	).toBeVisible()

	// Filter by Course
	await picker.getByLabel('Filter by course').selectOption('main')
	await expect(
		picker.getByRole('button', { name: /Slow Winter Stew/ }),
	).toBeVisible()
	await expect(salsaOption).toHaveCount(0)
	await picker.getByLabel('Filter by course').selectOption('')

	// Filter by Season
	await picker.getByLabel('Filter by season').selectOption('summer')
	await expect(salsaOption).toBeVisible()
	await expect(
		picker.getByRole('button', { name: /Slow Winter Stew/ }),
	).toHaveCount(0)
	await picker.getByLabel('Filter by season').selectOption('')

	// Ingredient search shows Matches cue and excludes heading names
	await search.fill('lime')
	await expect(salsaOption).toContainText('Matches lime')
	await expect(
		picker.getByRole('button', { name: /Herb Taco Bowl/ }),
	).toHaveCount(0)
})

test('on a phone, To try toggles from the Recipe menu and filters work inside the Add Meal sheet', async ({
	page,
	login,
}) => {
	await page.setViewportSize({ width: 390, height: 844 })
	const user = await login()
	const target = await prisma.recipe.create({
		data: {
			title: 'Weeknight Ramen',
			totalTime: 25,
			userId: user.id,
			householdId: user.householdId,
			ingredients: { create: [{ name: 'noodles', order: 0 }] },
			instructions: { create: [{ content: 'Cook noodles.', order: 0 }] },
		},
	})
	await prisma.recipe.create({
		data: {
			title: 'Sunday Roast',
			totalTime: 120,
			userId: user.id,
			householdId: user.householdId,
		},
	})

	await page.goto(`/recipes/${target.id}`)
	const moreButton = page.getByRole('button', { name: 'More actions' })
	await hydrated(moreButton)
	await moreButton.click()
	await page.getByRole('menuitem', { name: 'Add to To try' }).click()
	await expect
		.poll(
			async () =>
				(
					await prisma.recipe.findUniqueOrThrow({
						where: { id: target.id },
						select: { toTry: true },
					})
				).toTry,
		)
		.toBe(true)

	await page.goto('/plan')
	const addMeal = page.getByRole('button', { name: /^Add Meal to/ })
	await hydrated(addMeal)
	await addMeal.click()
	const sheet = page.getByRole('dialog', { name: 'Add Meal' })
	await expect(
		sheet.getByRole('button', { name: /Sunday Roast/ }),
	).toBeVisible()

	// Discovery filters start collapsed so more Recipes fit above the keyboard.
	await expect(
		sheet.getByRole('button', { name: 'To try', exact: true }),
	).toHaveCount(0)
	const toggleFilters = sheet.getByRole('button', { name: /^Toggle filters/ })
	await expect(toggleFilters).toHaveAttribute('aria-expanded', 'false')
	await toggleFilters.click()
	await expect(toggleFilters).toHaveAttribute('aria-expanded', 'true')

	await sheet.getByRole('button', { name: 'To try', exact: true }).click()
	await expect(toggleFilters).toHaveText('1')
	await expect(toggleFilters).toHaveAccessibleName('Toggle filters (1 active)')
	await expect(
		sheet.getByRole('button', { name: /Weeknight Ramen/ }),
	).toBeVisible()
	await expect(sheet.getByRole('button', { name: /Sunday Roast/ })).toHaveCount(
		0,
	)

	// Collapsing keeps the active filter, badge, summary, and Clear button visible.
	await toggleFilters.click()
	await expect(toggleFilters).toHaveAttribute('aria-expanded', 'false')
	await expect(toggleFilters).toHaveText('1')
	const summary = sheet.getByRole('group', { name: 'Active filters' })
	await expect(summary).toContainText('To try')
	await expect(sheet.getByRole('button', { name: /Sunday Roast/ })).toHaveCount(
		0,
	)
	await summary.getByRole('button', { name: 'Clear', exact: true }).click()
	await expect(toggleFilters).toBeFocused()
	await expect(
		sheet.getByRole('button', { name: /Sunday Roast/ }),
	).toBeVisible()

	// Menus hidden note + 0-result empty state with Clear filters button.
	const menu = await prisma.menu.create({
		data: {
			title: 'Weekend Feast',
			titleKey: 'weekend feast',
			householdId: user.householdId,
			sections: {
				create: {
					name: null,
					order: 0,
					items: {
						create: {
							kind: 'recipe',
							order: 0,
							recipeId: target.id,
							recipeTitle: target.title,
							scaleMultiplier: 1,
						},
					},
				},
			},
		},
	})
	await page.goto('/plan')
	const addMealAgain = page.getByRole('button', { name: /^Add Meal to/ })
	await hydrated(addMealAgain)
	await addMealAgain.click()
	const sheetAgain = page.getByRole('dialog', { name: 'Add Meal' })
	await expect(
		sheetAgain.getByRole('button', { name: /Weekend Feast/ }),
	).toBeVisible()
	await sheetAgain.getByRole('button', { name: /^Toggle filters/ }).click()
	await sheetAgain.getByRole('button', { name: 'To try', exact: true }).click()
	await expect(
		sheetAgain.getByText('Menus hidden while filtering'),
	).toBeVisible()
	await sheetAgain.getByPlaceholder('Search Recipes and Menus…').fill('zzzzzz')
	await expect(
		sheetAgain.getByText('No Recipes match these filters'),
	).toBeVisible()
	await sheetAgain
		.getByRole('button', { name: 'Clear filters', exact: true })
		.click()
	await expect(
		sheetAgain.getByText('Menus hidden while filtering'),
	).toHaveCount(0)
	await prisma.menu.delete({ where: { id: menu.id } })

	// Toggle back off via the phone ⋯ menu
	await page.goto(`/recipes/${target.id}`)
	const moreButtonAgain = page.getByRole('button', { name: 'More actions' })
	await hydrated(moreButtonAgain)
	await moreButtonAgain.click()
	await page.getByRole('menuitem', { name: 'Remove from To try' }).click()
	await expect
		.poll(
			async () =>
				(
					await prisma.recipe.findUniqueOrThrow({
						where: { id: target.id },
						select: { toTry: true },
					})
				).toTry,
		)
		.toBe(false)
})
