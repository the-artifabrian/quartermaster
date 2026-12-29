import {
	addDaysUTC,
	formatShortDay,
	getWeekStart,
	parseDate,
	serializeDate,
} from '#app/utils/date.ts'
import { prisma } from '#app/utils/db.server.ts'
import {
	browserToday,
	expect,
	hydrated,
	test,
} from '#tests/playwright-utils.ts'

test.use({ viewport: { width: 390, height: 844 } })

test('Plan Move to… offers rolling 7-day chips from Today with meal dots, date fallback, View action, and Undo', async ({
	page,
	login,
}) => {
	const user = await login()
	const today = browserToday()
	const weekStart = getWeekStart(today)
	const todayStr = serializeDate(today)
	const tomorrow = addDaysUTC(today, 1)
	const tomorrowStr = serializeDate(tomorrow)
	const inTwoDays = addDaysUTC(today, 2)
	const inTwoDaysLabel = formatShortDay(inTwoDays)
	const nextWeekDay = addDaysUTC(weekStart, 8)
	const nextWeekDayStr = serializeDate(nextWeekDay)
	const weekStartStr = serializeDate(weekStart)
	const nextWeekStartStr = serializeDate(addDaysUTC(weekStart, 7))
	// A different day guaranteed to be inside `weekStart` (works even on Sunday).
	const sameWeekOtherDay =
		serializeDate(addDaysUTC(weekStart, 0)) !== todayStr
			? addDaysUTC(weekStart, 0)
			: addDaysUTC(weekStart, 2)
	const sameWeekOtherDayStr = serializeDate(sameWeekOtherDay)

	const recipe = await prisma.recipe.create({
		data: {
			title: 'Roast Chicken',
			userId: user.id,
			householdId: user.householdId,
		},
	})
	const plan = await prisma.mealPlan.create({
		data: {
			householdId: user.householdId,
			weekStart,
		},
	})
	const meal = await prisma.meal.create({
		data: {
			mealPlanId: plan.id,
			date: today,
			order: 0,
			label: 'dinner',
			guestCount: 4,
			recipeItems: {
				create: {
					recipeId: recipe.id,
					recipeTitle: recipe.title,
					order: 0,
				},
			},
		},
	})
	await prisma.meal.create({
		data: {
			mealPlanId: plan.id,
			date: sameWeekOtherDay,
			order: 0,
			genericText: 'Leftovers',
		},
	})

	await page.goto(`/plan?weekStart=${weekStartStr}&day=${todayStr}`)
	const mobile = page.getByTestId('mobile-plan')
	const actions = mobile.getByRole('button', {
		name: 'Meal actions for Roast Chicken',
	})
	await hydrated(actions)
	await actions.click()
	await page.getByRole('menuitem', { name: 'Move to…' }).click()

	const sheet = page.getByRole('dialog', { name: 'Move to…' })
	await expect(sheet).toBeVisible()

	// Rolling 7 days start at Today, the current day chip is disabled, and its dot shows.
	const dayChips = sheet.getByRole('group', { name: 'Day' }).getByRole('button')
	await expect(dayChips).toHaveCount(7)
	await expect(dayChips.nth(0)).toContainText('Today')
	await expect(dayChips.nth(0)).toBeDisabled()
	await expect(dayChips.nth(0).locator('[data-meal-dot]')).toHaveCount(1)
	await expect(dayChips.nth(1)).toContainText('Tomorrow')
	await expect(dayChips.nth(2)).toContainText(inTwoDaysLabel)

	// Same-week move (via Date so it works on all 7 days including Sunday)
	// stays on the current day and offers Undo + View.
	await sheet.getByLabel('Date').fill(sameWeekOtherDayStr)
	await sheet.getByRole('button', { name: 'Move', exact: true }).click()
	await expect(sheet).toBeHidden()
	await expect(page).toHaveURL(new RegExp(`day=${todayStr}`))
	await expect(
		page.getByRole('button', { name: 'View', exact: true }),
	).toBeVisible()
	await expect
		.poll(() =>
			prisma.meal.findUniqueOrThrow({ where: { id: meal.id } }).then((m) => ({
				date: serializeDate(m.date),
				label: m.label,
				guestCount: m.guestCount,
			})),
		)
		.toEqual({ date: sameWeekOtherDayStr, label: 'dinner', guestCount: 4 })

	// Undo restores Today while preserving metadata.
	const undoButton = page.getByRole('button', { name: 'Undo', exact: true })
	await expect(undoButton).toBeVisible()
	await undoButton.click()
	await expect
		.poll(() =>
			prisma.meal.findUniqueOrThrow({ where: { id: meal.id } }).then((m) => ({
				date: serializeDate(m.date),
				label: m.label,
				guestCount: m.guestCount,
			})),
		)
		.toEqual({ date: todayStr, label: 'dinner', guestCount: 4 })

	// 1-tap rolling chip move to Tomorrow works cleanly and Undo restores Today.
	await hydrated(actions)
	await actions.click()
	await page.getByRole('menuitem', { name: 'Move to…' }).click()
	await page
		.getByRole('dialog', { name: 'Move to…' })
		.getByRole('button', { name: /^Tomorrow\b/ })
		.click()
	await expect
		.poll(() =>
			prisma.meal
				.findUniqueOrThrow({ where: { id: meal.id } })
				.then((m) => serializeDate(m.date)),
		)
		.toBe(tomorrowStr)
	const tomorrowUndo = page.getByRole('button', { name: 'Undo', exact: true })
	await expect(tomorrowUndo).toBeVisible()
	await tomorrowUndo.click()
	await expect
		.poll(() =>
			prisma.meal
				.findUniqueOrThrow({ where: { id: meal.id } })
				.then((m) => serializeDate(m.date)),
		)
		.toBe(todayStr)

	// Date picker fallback moves to another week (jumps), and cross-week Undo moves it back.
	await page.goto(`/plan?weekStart=${weekStartStr}&day=${todayStr}`)
	await hydrated(actions)
	await actions.click()
	await page.getByRole('menuitem', { name: 'Move to…' }).click()
	const sheet2 = page.getByRole('dialog', { name: 'Move to…' })
	await sheet2.getByLabel('Date').fill(nextWeekDayStr)
	await sheet2.getByRole('button', { name: 'Move', exact: true }).click()
	await expect
		.poll(() =>
			prisma.meal
				.findUniqueOrThrow({ where: { id: meal.id } })
				.then((m) => serializeDate(m.date)),
		)
		.toBe(nextWeekDayStr)
	await expect(page).toHaveURL(new RegExp(`weekStart=${nextWeekStartStr}`))

	const crossWeekUndo = page.getByRole('button', { name: 'Undo', exact: true })
	await expect(crossWeekUndo).toBeVisible()
	await crossWeekUndo.click()
	await expect
		.poll(() =>
			prisma.meal
				.findUniqueOrThrow({ where: { id: meal.id } })
				.then((m) => serializeDate(m.date)),
		)
		.toBe(todayStr)
	await expect(page).toHaveURL(new RegExp(`weekStart=${weekStartStr}`))

	// Move again, then delete the Meal externally before clicking Undo:
	// shows a graceful toast and never triggers the ErrorBoundary.
	await hydrated(actions)
	await actions.click()
	await page.getByRole('menuitem', { name: 'Move to…' }).click()
	await page
		.getByRole('dialog', { name: 'Move to…' })
		.getByRole('button', { name: /^Tomorrow\b/ })
		.click()
	const staleUndo = page.getByRole('button', { name: 'Undo', exact: true })
	await expect(staleUndo).toBeVisible()
	await prisma.meal.delete({ where: { id: meal.id } })
	await staleUndo.click()
	await expect(page.getByText('That Meal was just deleted.')).toBeVisible()
	await expect(page.getByTestId('mobile-plan')).toBeVisible()
})

test('Move Undo toast dismisses on sheet open, phone Add Meal avoids autoFocus, On Shopping shows on MealCard, and invalid Edit details keeps the form open', async ({
	page,
	login,
}) => {
	const user = await login()
	const today = browserToday()
	const weekStart = getWeekStart(today)
	const todayStr = serializeDate(today)
	const weekStartStr = serializeDate(weekStart)
	const tomorrowStr = serializeDate(addDaysUTC(today, 1))

	const recipe = await prisma.recipe.create({
		data: {
			title: 'Garlic Pasta',
			userId: user.id,
			householdId: user.householdId,
			ingredients: {
				create: [{ name: 'spaghetti', amount: '200', unit: 'g', order: 0 }],
			},
		},
	})
	const plan = await prisma.mealPlan.create({
		data: { householdId: user.householdId, weekStart },
	})
	const meal = await prisma.meal.create({
		data: {
			mealPlanId: plan.id,
			date: today,
			order: 0,
			label: 'dinner',
			guestCount: 2,
			recipeItems: {
				create: { recipeId: recipe.id, recipeTitle: recipe.title, order: 0 },
			},
		},
	})
	const list = await prisma.shoppingList.create({
		data: { userId: user.id, householdId: user.householdId, name: 'Shopping' },
	})
	const shopItem = await prisma.shoppingListItem.create({
		data: {
			listId: list.id,
			name: 'spaghetti',
			quantity: '200',
			unit: 'g',
			source: 'plan',
			horizon: 'next',
		},
	})
	await prisma.mealShoppingContribution.create({
		data: {
			mealId: meal.id,
			itemId: shopItem.id,
			name: 'spaghetti',
			canonicalName: 'spaghetti',
			quantity: '200',
			unit: 'g',
		},
	})

	await page.goto(`/plan?weekStart=${weekStartStr}&day=${todayStr}`)
	const mobile = page.getByTestId('mobile-plan')
	const actions = mobile.getByRole('button', {
		name: 'Meal actions for Garlic Pasta',
	})
	await hydrated(actions)
	await actions.click()
	await expect(
		page.getByRole('menuitem', { name: 'On Shopping' }),
	).toBeVisible()
	await page.keyboard.press('Escape')

	// Phone Add Meal sheet does not autoFocus the search input.
	const addBtn = page.getByRole('button', { name: /^Add Meal to/ })
	await hydrated(addBtn)
	await addBtn.click()
	const addSheet = page.getByRole('dialog', { name: 'Add Meal' })
	const search = addSheet.getByPlaceholder('Search Recipes and Menus…')
	await expect(search).toBeVisible()
	await expect(search).not.toBeFocused()
	await page.keyboard.press('Escape')
	await expect(addSheet).toBeHidden()

	// Edit details with a changed date + invalid guests fails Zod validation
	// without closing the form or losing edits.
	await actions.click()
	await page.getByRole('menuitem', { name: 'Edit details' }).click()
	const editSheet = page.getByRole('dialog', { name: 'Edit details' })
	await expect(editSheet).toBeVisible()
	await editSheet.locator('form').evaluate((form) => {
		;(form as HTMLFormElement).noValidate = true
	})
	await editSheet.getByLabel('Date').fill(tomorrowStr)
	await editSheet.getByLabel('Guests').fill('1000')
	await editSheet.getByRole('button', { name: 'Save' }).click()
	await expect(editSheet).toBeVisible()
	await expect(editSheet.getByRole('alert')).not.toBeEmpty()
	await expect(editSheet.getByLabel('Guests')).toHaveValue('1000')
	await expect(editSheet.getByLabel('Date')).toHaveValue(tomorrowStr)
	await page.keyboard.press('Escape')
	await expect(editSheet).toBeHidden()

	// Opening a sheet dismisses an active Move Undo toast.
	await actions.click()
	await page.getByRole('menuitem', { name: 'Move to…' }).click()
	await page
		.getByRole('dialog', { name: 'Move to…' })
		.getByRole('button', { name: /^Tomorrow\b/ })
		.click()
	const undoButton = page.getByRole('button', { name: 'Undo', exact: true })
	await expect(undoButton).toBeVisible()
	await expect
		.poll(() =>
			prisma.meal
				.findUniqueOrThrow({ where: { id: meal.id } })
				.then((m) => serializeDate(m.date)),
		)
		.toBe(tomorrowStr)
	await addBtn.click()
	await expect(addSheet).toBeVisible()
	await expect(undoButton).toBeHidden()
})

test('Unified Add to Plan uses chips and date fallback on both Recipe and Menu detail', async ({
	page,
	login,
}) => {
	const user = await login()
	const today = browserToday()
	const futureDate = serializeDate(addDaysUTC(today, 14))

	const recipe = await prisma.recipe.create({
		data: {
			title: 'Miso Salmon',
			userId: user.id,
			householdId: user.householdId,
		},
	})
	const menu = await prisma.menu.create({
		data: {
			title: 'Sunday Supper',
			titleKey: 'sunday supper',
			defaultGuestCount: 6,
			householdId: user.householdId,
			sections: {
				create: {
					order: 0,
					items: {
						create: {
							kind: 'recipe',
							recipeId: recipe.id,
							recipeTitle: recipe.title,
							scaleMultiplier: 1,
							order: 0,
						},
					},
				},
			},
		},
	})

	// Recipe detail Add to Plan with future date fallback + label chip.
	await page.goto(`/recipes/${recipe.id}`)
	const recipeAdd = page.getByRole('button', {
		name: 'Add to Plan',
		exact: true,
	})
	await hydrated(recipeAdd)
	await recipeAdd.click()
	const recipeSheet = page.getByRole('dialog', { name: 'Add to Plan' })
	await expect(
		recipeSheet.getByRole('button', { name: 'Today' }),
	).toHaveAttribute('aria-pressed', 'true')
	await recipeSheet.getByRole('button', { name: 'Lunch' }).click()
	await recipeSheet.getByLabel('Date', { exact: true }).fill(futureDate)
	await expect(
		recipeSheet.getByRole('button', { name: 'Today' }),
	).toHaveAttribute('aria-pressed', 'false')
	await recipeSheet
		.getByRole('button', { name: 'Add to Plan', exact: true })
		.click()
	await expect(recipeSheet).toBeHidden()
	await expect
		.poll(() =>
			prisma.meal.findFirst({
				where: {
					mealPlan: { householdId: user.householdId },
					sourceMenuId: null,
				},
				select: { date: true, label: true },
			}),
		)
		.toEqual({ date: parseDate(futureDate), label: 'lunch' })

	// Menu detail Add to Plan with chip day + label + serving time + guests.
	await page.goto(`/recipes/menus/${menu.id}`)
	const menuAdd = page.getByRole('button', { name: 'Add to Plan', exact: true })
	await hydrated(menuAdd)
	await menuAdd.click()
	const menuSheet = page.getByRole('dialog', { name: 'Add to Plan' })
	await menuSheet.getByRole('button', { name: 'Tomorrow' }).click()
	await menuSheet.getByRole('button', { name: 'Dinner' }).click()
	await menuSheet.getByLabel('Serving time').fill('19:30')
	await expect(menuSheet.getByLabel('Guests')).toHaveValue('6')
	await menuSheet
		.getByRole('button', { name: 'Add to Plan', exact: true })
		.click()
	await expect(page).toHaveURL(/\/plan/)
	const tomorrow = serializeDate(addDaysUTC(today, 1))
	await expect
		.poll(() =>
			prisma.meal.findFirst({
				where: {
					mealPlan: { householdId: user.householdId },
					sourceMenuId: menu.id,
				},
				select: { date: true, label: true, guestCount: true, servingAt: true },
			}),
		)
		.toMatchObject({
			date: parseDate(tomorrow),
			label: 'dinner',
			guestCount: 6,
		})
})

test('New Menu creates a Menu with Recipes and notes in one pass', async ({
	page,
	login,
}) => {
	const user = await login()
	const recipe = await prisma.recipe.create({
		data: {
			title: 'Garlic Noodles',
			userId: user.id,
			householdId: user.householdId,
		},
	})

	await page.goto('/recipes/menus/new')
	await hydrated(page.getByRole('button', { name: 'Save', exact: true }))
	await page.getByLabel('Title', { exact: true }).fill('Friday Noodles')
	await page.getByRole('button', { name: 'Add Recipe' }).click()
	await page.getByRole('button', { name: /Garlic Noodles/ }).click()
	await page.getByRole('button', { name: 'Add note' }).click()
	await page
		.getByPlaceholder('e.g. Lemonade with mint, mixed just before serving')
		.fill('Bring chopsticks')
	await page.getByRole('button', { name: 'Save', exact: true }).click()

	await expect(page).toHaveURL(/\/recipes\/menus\/(?!new$)[a-z0-9]+$/)
	await expect(
		page.getByRole('heading', { name: 'Friday Noodles' }),
	).toBeVisible()
	await expect(page.getByRole('link', { name: 'Garlic Noodles' })).toBeVisible()
	await expect(page.getByText('Bring chopsticks')).toBeVisible()

	const saved = await prisma.menu.findFirstOrThrow({
		where: { householdId: user.householdId, title: 'Friday Noodles' },
		include: {
			sections: { include: { items: { orderBy: { order: 'asc' } } } },
		},
	})
	expect(
		saved.sections[0]?.items.map((item) => [
			item.kind,
			item.recipeId,
			item.note,
		]),
	).toEqual([
		['recipe', recipe.id, null],
		['note', null, 'Bring chopsticks'],
	])

	// Duplicate title on /recipes/menus/new preserves entered sections/items.
	await page.goto('/recipes/menus/new')
	await hydrated(page.getByRole('button', { name: 'Save', exact: true }))
	await page.getByLabel('Title', { exact: true }).fill('Friday Noodles')
	await page.getByRole('button', { name: 'Add Recipe' }).click()
	await page.getByRole('button', { name: /Garlic Noodles/ }).click()
	await page.getByRole('button', { name: 'Add note' }).click()
	await page
		.getByPlaceholder('e.g. Lemonade with mint, mixed just before serving')
		.fill('Sparkling water')
	await page.getByRole('button', { name: 'Save', exact: true }).click()
	await expect(
		page.getByText('You already have a Menu with this title'),
	).toBeVisible()
	await expect(
		page.getByRole('button', { name: 'Garlic Noodles actions' }),
	).toBeVisible()
	await expect(
		page.getByPlaceholder('e.g. Lemonade with mint, mixed just before serving'),
	).toHaveValue('Sparkling water')
})

test('Recipe form places + Ingredient, + Heading, and + Add step at the bottom of their lists', async ({
	page,
	login,
}) => {
	const user = await login()
	const recipe = await prisma.recipe.create({
		data: {
			title: 'Position Check',
			userId: user.id,
			householdId: user.householdId,
			ingredients: {
				create: [
					{ name: 'flour', amount: '200', unit: 'g', order: 0 },
					{ name: 'water', amount: '120', unit: 'ml', order: 1 },
				],
			},
			instructions: {
				create: [
					{ content: 'Mix flour and water.', order: 0 },
					{ content: 'Rest for 20 minutes.', order: 1 },
				],
			},
		},
	})

	await page.goto(`/recipes/${recipe.id}/edit`)
	const addIngredient = page.getByRole('button', {
		name: 'Add ingredient',
		exact: true,
	})
	const addHeading = page.getByRole('button', {
		name: 'Add heading',
		exact: true,
	})
	const addStep = page.getByRole('button', { name: 'Add step', exact: true })
	await hydrated(addIngredient)

	const lastIngredientRow = page.getByRole('button', { name: /water/ })
	const ingBtnBox = (await addIngredient.boundingBox())!
	const headingBtnBox = (await addHeading.boundingBox())!
	const lastIngBox = (await lastIngredientRow.boundingBox())!
	expect(ingBtnBox.y).toBeGreaterThan(lastIngBox.y)
	expect(headingBtnBox.y).toBeGreaterThan(lastIngBox.y)

	const lastStep = page.getByLabel('Step 2', { exact: true })
	const addStepBox = (await addStep.boundingBox())!
	const lastStepBox = (await lastStep.boundingBox())!
	expect(addStepBox.y).toBeGreaterThan(lastStepBox.y)

	// Clicking the bottom buttons appends new rows directly above them.
	await addIngredient.click()
	await expect(page.getByLabel('Ingredient 3 name')).toBeVisible()
	await addStep.click()
	await expect(page.getByLabel('Step 3', { exact: true })).toBeVisible()
})

test('Inline Recipe notes add, edit, offline error, and Demo user support', async ({
	page,
	context,
	login,
}) => {
	const user = await login()
	await prisma.user.update({
		where: { id: user.id },
		data: { demoExpiresAt: new Date(Date.now() + 60 * 60 * 1000) },
	})
	const recipe = await prisma.recipe.create({
		data: {
			title: 'Quick Note Soup',
			userId: user.id,
			householdId: user.householdId,
			instructions: { create: { content: 'Simmer for 10 minutes.', order: 0 } },
		},
	})

	await page.goto(`/recipes/${recipe.id}`)

	// Duration cue stays bold ink without a misleading underline while the
	// tactile 44px timer pill sits beneath the step.
	const cue = page.getByTestId('cooking-duration-cue')
	await expect(cue).toHaveText('for 10 minutes')
	await expect(cue).toHaveCSS('font-weight', '600')
	await expect(cue).toHaveCSS('color', 'rgb(26, 25, 21)')
	await expect(cue).toHaveCSS('text-decoration-line', 'none')
	const timerPill = page.getByTestId('step-timer-pill')
	await expect(timerPill).toHaveRole('button')
	await expect(timerPill).toHaveAccessibleName('Start 10 min timer')

	// Add a note inline as a Demo user.
	const addNote = page.getByRole('button', { name: 'Add note', exact: true })
	await hydrated(addNote)
	await addNote.click()
	await page.getByLabel('Notes', { exact: true }).fill('Add lemon at the end.')
	await page.getByRole('button', { name: 'Save', exact: true }).click()
	await expect(page.getByText('Add lemon at the end.')).toBeVisible()
	await expect
		.poll(() =>
			prisma.recipe
				.findUniqueOrThrow({
					where: { id: recipe.id },
					select: { notes: true },
				})
				.then((r) => r.notes),
		)
		.toBe('Add lemon at the end.')

	// Offline edit keeps the draft and shows clear feedback.
	await page.getByRole('button', { name: 'Edit notes' }).click()
	await page.getByLabel('Notes', { exact: true }).fill('Offline draft note.')
	await context.setOffline(true)
	await page.getByRole('button', { name: 'Save', exact: true }).click()
	await expect(
		page.getByText(
			'You’re offline, so your note wasn’t saved. Your text is still here.',
		),
	).toBeVisible()
	await expect(page.getByLabel('Notes', { exact: true })).toHaveValue(
		'Offline draft note.',
	)
	await context.setOffline(false)

	// Re-save online succeeds.
	await page.getByRole('button', { name: 'Save', exact: true }).click()
	await expect(page.getByText('Offline draft note.')).toBeVisible()
	await expect
		.poll(() =>
			prisma.recipe
				.findUniqueOrThrow({
					where: { id: recipe.id },
					select: { notes: true },
				})
				.then((r) => r.notes),
		)
		.toBe('Offline draft note.')

	// Clearing notes with whitespace persists null.
	await page.getByRole('button', { name: 'Edit notes' }).click()
	await page.getByLabel('Notes', { exact: true }).fill('   \n  ')
	await page.getByRole('button', { name: 'Save', exact: true }).click()
	await expect(
		page.getByRole('button', { name: 'Add note', exact: true }),
	).toBeVisible()
	await expect
		.poll(() =>
			prisma.recipe
				.findUniqueOrThrow({
					where: { id: recipe.id },
					select: { notes: true },
				})
				.then((r) => r.notes),
		)
		.toBeNull()
})

test('Recipe-to-Recipe navigation isolates RecipeNotes drafts and Menu Add to Plan keeps validation errors', async ({
	page,
	login,
}) => {
	const user = await login()
	const recipeB = await prisma.recipe.create({
		data: {
			title: 'Herb Butter',
			userId: user.id,
			householdId: user.householdId,
			notes: 'Keep cold.',
		},
	})
	const recipeA = await prisma.recipe.create({
		data: {
			title: 'Steak with Herb Butter',
			userId: user.id,
			householdId: user.householdId,
			ingredients: {
				create: {
					name: 'herb butter',
					linkedRecipeId: recipeB.id,
					order: 0,
				},
			},
		},
	})
	const emptyMenu = await prisma.menu.create({
		data: {
			title: 'Validation Menu',
			titleKey: 'validation menu',
			householdId: user.householdId,
			sections: { create: { order: 0 } },
		},
	})

	await page.goto(`/recipes/${recipeA.id}`)
	const addNote = page.getByRole('button', { name: 'Add note', exact: true })
	await hydrated(addNote)
	await addNote.click()
	await page.getByLabel('Notes', { exact: true }).fill('Draft for recipe A')
	await page.getByRole('link', { name: /herb butter/i }).click()
	await expect(page).toHaveURL(`/recipes/${recipeB.id}`)
	await expect(page.getByText('Keep cold.')).toBeVisible()
	await expect(page.getByText('Draft for recipe A')).toHaveCount(0)

	// Empty Menu Add to Plan retains its error inside the sheet.
	await page.goto(`/recipes/menus/${emptyMenu.id}`)
	const addToPlan = page.getByRole('button', {
		name: 'Add to Plan',
		exact: true,
	})
	await hydrated(addToPlan)
	await addToPlan.click()
	const sheet = page.getByRole('dialog', { name: 'Add to Plan' })
	await sheet.getByRole('button', { name: 'Add to Plan', exact: true }).click()
	await expect(sheet.getByRole('alert')).toBeVisible()
	await expect(sheet).toBeVisible()
})

test('Shopping shows contributing Meal provenance inside item menu and edit sheet, ignoring orphans', async ({
	page,
	login,
}) => {
	const user = await login()
	const list = await prisma.shoppingList.create({
		data: { userId: user.id, householdId: user.householdId },
	})
	const planDate = getWeekStart(addDaysUTC(browserToday(), 7))
	const secondDate = addDaysUTC(planDate, 1)
	const firstDayLabel = formatShortDay(planDate)
	const secondDayLabel = formatShortDay(secondDate)
	const plan = await prisma.mealPlan.create({
		data: {
			householdId: user.householdId,
			weekStart: getWeekStart(planDate),
		},
	})
	const menu = await prisma.menu.create({
		data: {
			title: 'Holiday Spread',
			titleKey: 'holiday spread',
			householdId: user.householdId,
		},
	})
	const mealFromMenu = await prisma.meal.create({
		data: {
			mealPlanId: plan.id,
			date: planDate,
			order: 0,
			label: 'dinner',
			sourceMenuId: menu.id,
		},
	})
	const mealFromRecipe = await prisma.meal.create({
		data: {
			mealPlanId: plan.id,
			date: secondDate,
			order: 0,
			label: 'lunch',
			recipeItems: {
				create: { recipeTitle: 'Tomato Soup', order: 0 },
			},
		},
	})
	await prisma.shoppingListItem.create({
		data: {
			listId: list.id,
			name: 'garlic',
			quantity: '4',
			unit: 'cloves',
			source: 'generated',
			horizon: 'next',
			mealContributions: {
				create: [
					{
						mealId: mealFromMenu.id,
						name: 'garlic',
						canonicalName: 'garlic',
						quantity: '3',
						unit: 'cloves',
					},
					{
						mealId: mealFromRecipe.id,
						name: 'garlic',
						canonicalName: 'garlic',
						quantity: '1',
						unit: 'clove',
					},
					{
						mealId: null,
						name: 'garlic',
						canonicalName: 'garlic',
						quantity: '2',
						unit: 'cloves',
					},
				],
			},
		},
	})

	await page.goto('/shopping')
	const row = page.getByRole('group', { name: 'garlic shopping item' })
	await expect(row).toBeVisible()
	// Main row stays uncluttered.
	await expect(row.getByText('Holiday Spread')).toHaveCount(0)
	await expect(row.getByText('Tomato Soup')).toHaveCount(0)

	// Menu shows both contributing Meals (and ignores the orphan).
	const actions = row.getByRole('button', { name: 'Item actions' })
	await hydrated(actions)
	await actions.click()
	const provenance = page.getByTestId('shopping-item-provenance')
	await expect(provenance).toBeVisible()
	await expect(
		provenance.getByText(`${firstDayLabel} Dinner · Holiday Spread`),
	).toBeVisible()
	await expect(
		provenance.getByText(`${secondDayLabel} Lunch · Tomato Soup`),
	).toBeVisible()
	await expect(provenance.locator('li')).toHaveCount(2)

	// Edit sheet also shows the provenance.
	await page.getByRole('menuitem', { name: 'Edit', exact: true }).click()
	const sheet = page.getByRole('dialog', { name: 'Edit item' })
	await expect(sheet.getByTestId('shopping-item-provenance')).toBeVisible()
	await expect(
		sheet.getByText(`${firstDayLabel} Dinner · Holiday Spread`),
	).toBeVisible()
})
