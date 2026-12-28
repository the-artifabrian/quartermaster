import { parseDate, serializeDate } from '#app/utils/date.ts'
import { prisma } from '#app/utils/db.server.ts'
import { expect, hydrated, test } from '#tests/playwright-utils.ts'

test.use({ viewport: { width: 390, height: 844 } })

test('In-place step timers start without checking the step, support pause/resume/+1m/cancel, and reach Done', async ({
	page,
	login,
}) => {
	const user = await login()
	const recipe = await prisma.recipe.create({
		data: {
			title: 'Herb Roast',
			userId: user.id,
			householdId: user.householdId,
			instructions: {
				create: [
					{ content: 'Roast for 12 to 15 minutes until golden.', order: 0 },
					{ content: 'Baste quickly for 1 second.', order: 1 },
				],
			},
		},
	})

	await page.goto(`/recipes/${recipe.id}`)
	const step1 = page
		.locator('[data-step-id]')
		.filter({ hasText: 'Roast for 12 to 15 minutes until golden.' })
	const rangeCue = step1.getByRole('button', { name: 'Start 12 min timer' })
	await hydrated(rangeCue)

	// Ranged duration defaults to lower bound (12 min) and does NOT check the step.
	await rangeCue.click()
	await expect(step1.getByRole('checkbox')).toHaveAttribute(
		'aria-checked',
		'false',
	)

	const tray = page.getByTestId('recipe-timer-tray')
	await expect(tray).toBeVisible()
	const summary = tray.getByTestId('recipe-timer-summary')
	await expect(summary).toContainText('Step 1')
	await expect(summary.getByTestId('recipe-timer-countdown')).toHaveText(
		/^(12:00|11:59)$/,
	)
	await summary.click()
	const firstPill = tray.getByTestId('recipe-timer-pill').first()
	await expect(firstPill).toHaveAttribute('data-timer-status', 'running')
	await expect(firstPill.getByTestId('recipe-timer-countdown')).toHaveText(
		/^(12:00|11:59)$/,
	)
	await expect(firstPill).toContainText('Step 1 · 12 min')

	// Tapping an already-running cue focuses the timer instead of duplicating it.
	const activeCue = step1.getByRole('button', { name: 'View 12 min timer' })
	await expect(activeCue).toHaveAttribute('data-timer-active', 'true')
	await activeCue.click()
	await expect(tray.getByTestId('recipe-timer-pill')).toHaveCount(1)

	// Pause freezes the timer.
	await firstPill.getByRole('button', { name: /Pause/ }).click()
	await expect(firstPill).toHaveAttribute('data-timer-status', 'paused')
	await expect(firstPill).toContainText('Paused')

	// +1m extends paused timer from ~12:00 to ~13:00.
	await firstPill.getByRole('button', { name: /Add 1 minute/ }).click()
	await expect(firstPill.getByTestId('recipe-timer-countdown')).toHaveText(
		/^(13:00|12:59)$/,
	)

	// Resume transitions back to running.
	await firstPill.getByRole('button', { name: /Resume/ }).click()
	await expect(firstPill).toHaveAttribute('data-timer-status', 'running')

	// Stopping a running timer shows a 5s Undo toast that restores it.
	await firstPill.getByRole('button', { name: /Stop/ }).click()
	await expect(tray).toBeHidden()
	const undoToast = page
		.locator('.undo-toaster [data-sonner-toast]')
		.filter({ hasText: 'Stopped Step 1 · 12 min' })
	await expect(undoToast).toBeVisible()
	await undoToast.getByRole('button', { name: 'Undo' }).click()
	await expect(tray).toBeVisible()
	await tray.getByTestId('recipe-timer-summary').click()
	await tray.getByRole('button', { name: /Stop/ }).click()
	await expect(tray).toBeHidden()

	// Keyboard Enter on a duration cue starts a timer without checking the step.
	const step2 = page
		.locator('[data-step-id]')
		.filter({ hasText: 'Baste quickly for 1 second.' })
	const shortCue = step2.getByRole('button', { name: 'Start 1 sec timer' })
	await shortCue.focus()
	await shortCue.press('Enter')
	await expect(step2.getByRole('checkbox')).toHaveAttribute(
		'aria-checked',
		'false',
	)

	// Timer reaches 00:00 / Done state and auto-expands with Stop.
	const shortPill = tray.getByTestId('recipe-timer-pill').first()
	await expect(shortPill).toHaveAttribute('data-timer-status', 'done', {
		timeout: 5_000,
	})
	await expect(shortPill.getByTestId('recipe-timer-countdown')).toHaveText(
		'00:00',
	)
	await expect(shortPill).toContainText('Done')

	// Stop clears the Done timer.
	await shortPill.getByRole('button', { name: /^Stop / }).click()
	await expect(tray).toBeHidden()
})

test('Multi-dish Meal switcher switches siblings via replace, keeps scale/checks/timers, and marks cooked', async ({
	page,
	login,
}) => {
	const user = await login()
	const monday = parseDate('2026-11-16')
	const mondayStr = serializeDate(monday)

	const main = await prisma.recipe.create({
		data: {
			title: 'Roast Chicken',
			userId: user.id,
			householdId: user.householdId,
			ingredients: {
				create: { name: 'chicken thighs', amount: '4', unit: null, order: 0 },
			},
			instructions: {
				create: { content: 'Bake for 25 minutes.', order: 0 },
			},
		},
	})
	const side = await prisma.recipe.create({
		data: {
			title: 'Lemon Potatoes',
			userId: user.id,
			householdId: user.householdId,
			ingredients: {
				create: { name: 'potatoes', amount: '500', unit: 'g', order: 0 },
			},
			instructions: {
				create: { content: 'Toss and roast for 15 minutes.', order: 0 },
			},
		},
	})
	const plan = await prisma.mealPlan.create({
		data: { householdId: user.householdId, weekStart: monday },
	})
	const meal = await prisma.meal.create({
		data: {
			mealPlanId: plan.id,
			date: monday,
			order: 0,
			label: 'dinner',
			recipeItems: {
				create: [
					{
						recipeId: main.id,
						recipeTitle: main.title,
						scaleMultiplier: 2,
						cooked: false,
						order: 0,
					},
					{
						recipeId: side.id,
						recipeTitle: side.title,
						scaleMultiplier: 1,
						cooked: false,
						order: 1,
					},
				],
			},
		},
		include: { recipeItems: { orderBy: { order: 'asc' } } },
	})
	const mainItem = meal.recipeItems[0]!

	// Open the first dish from Plan.
	await page.goto(`/plan?weekStart=${mondayStr}&day=${mondayStr}`)
	const mobilePlan = page.getByTestId('mobile-plan')
	const mainLink = mobilePlan.getByRole('link', { name: 'Roast Chicken' })
	await hydrated(mainLink)
	await mainLink.click()

	await expect(page).toHaveURL(
		new RegExp(
			`/recipes/${main.id}\\?.*scale=2.*mealId=${meal.id}&mealItemId=${mainItem.id}`,
		),
	)
	const switcher = page.getByTestId('meal-dish-switcher')
	await expect(switcher).toBeVisible()
	await expect(
		switcher.getByRole('link', { name: /Roast Chicken/ }),
	).toHaveAttribute('aria-current', 'page')
	await expect(
		switcher.getByRole('link', { name: /Lemon Potatoes/ }),
	).toBeVisible()

	// Check off an ingredient and start a timer on Roast Chicken.
	const chickenRow = page
		.locator('#ingredients-list [role="checkbox"]')
		.filter({ hasText: 'chicken thighs' })
	await hydrated(chickenRow)
	await chickenRow.click()
	await expect(chickenRow).toHaveAttribute('aria-checked', 'true')
	await page.getByRole('button', { name: 'Start 25 min timer' }).click()
	await expect(page.getByTestId('recipe-timer-tray')).toBeVisible()

	// Switch to Lemon Potatoes via switcher (replace: true).
	await switcher.getByRole('link', { name: /Lemon Potatoes/ }).click()
	await expect(page).toHaveURL(
		new RegExp(`/recipes/${side.id}\\?mealId=${meal.id}&mealItemId=`),
	)
	await expect(
		switcher.getByRole('link', { name: /Lemon Potatoes/ }),
	).toHaveAttribute('aria-current', 'page')
	// Active timer survives switching sibling dishes; expand to see Recipe title.
	await page.getByTestId('recipe-timer-summary').click()
	await expect(page.getByTestId('recipe-timer-tray')).toContainText(
		'Step 1 · 25 min',
	)
	await expect(page.getByTestId('recipe-timer-tray')).toContainText(
		'Roast Chicken',
	)
	// Potatoes has its own unchecked progress.
	const potatoesRow = page
		.locator('#ingredients-list [role="checkbox"]')
		.filter({ hasText: 'potatoes' })
	await expect(potatoesRow).toHaveAttribute('aria-checked', 'false')

	// Switch back to Roast Chicken: scale=2 and checked ingredient are preserved.
	await switcher.getByRole('link', { name: /Roast Chicken/ }).click()
	await expect(page).toHaveURL(
		new RegExp(
			`/recipes/${main.id}\\?scale=2&mealId=${meal.id}&mealItemId=${mainItem.id}`,
		),
	)
	await expect(
		page
			.locator('#ingredients-list [role="checkbox"]')
			.filter({ hasText: 'chicken thighs' }),
	).toHaveAttribute('aria-checked', 'true')

	// Finish bar offers Next: Lemon Potatoes → before marking cooked.
	const finishBar = page.getByTestId('cooking-finish-actions')
	await expect(
		finishBar.getByRole('link', { name: /Next: Lemon Potatoes/ }),
	).toBeVisible()

	// Mark Roast Chicken cooked from the Finish bar (clears local cooking checks).
	const markCooked = finishBar.getByRole('button', {
		name: 'Mark Roast Chicken cooked',
	})
	await markCooked.click()
	await expect(
		finishBar.getByRole('button', { name: 'Mark Roast Chicken not cooked' }),
	).toHaveAttribute('aria-pressed', 'true')
	await expect(
		page
			.locator('#ingredients-list [role="checkbox"]')
			.filter({ hasText: 'chicken thighs' }),
	).toHaveAttribute('aria-checked', 'false')
	await expect
		.poll(() =>
			prisma.mealRecipeItem
				.findUniqueOrThrow({ where: { id: mainItem.id } })
				.then((item) => item.cooked),
		)
		.toBe(true)

	// Because switching used replace: true, nav bar Back returns straight to /plan.
	await page
		.locator('[data-nav-bar]')
		.getByRole('link', { name: 'Back to Plan' })
		.click()
	await expect(page).toHaveURL(/\/plan/)
})

test('MealDishSwitcher disambiguates duplicate recipeId entries [A 1x, A 2x, B] and toasts on cooked error', async ({
	page,
	login,
}) => {
	const user = await login()
	const monday = parseDate('2026-11-23')
	const recipeA = await prisma.recipe.create({
		data: {
			title: 'Herb Rice',
			userId: user.id,
			householdId: user.householdId,
		},
	})
	const recipeB = await prisma.recipe.create({
		data: {
			title: 'Green Beans',
			userId: user.id,
			householdId: user.householdId,
		},
	})
	const plan = await prisma.mealPlan.create({
		data: { householdId: user.householdId, weekStart: monday },
	})
	const meal = await prisma.meal.create({
		data: {
			mealPlanId: plan.id,
			date: monday,
			order: 0,
			label: 'dinner',
			recipeItems: {
				create: [
					{
						recipeId: recipeA.id,
						recipeTitle: recipeA.title,
						scaleMultiplier: 1,
						cooked: false,
						order: 0,
					},
					{
						recipeId: recipeA.id,
						recipeTitle: recipeA.title,
						scaleMultiplier: 2,
						cooked: false,
						order: 1,
					},
					{
						recipeId: recipeB.id,
						recipeTitle: recipeB.title,
						scaleMultiplier: 1,
						cooked: false,
						order: 2,
					},
				],
			},
		},
		include: { recipeItems: { orderBy: { order: 'asc' } } },
	})
	const [firstA, secondA] = meal.recipeItems

	// Open the second Herb Rice (2x) directly via mealItemId.
	await page.goto(
		`/recipes/${recipeA.id}?scale=2&mealId=${meal.id}&mealItemId=${secondA!.id}`,
	)
	const switcher = page.getByTestId('meal-dish-switcher')
	const activeLinks = switcher.locator('a[aria-current="page"]')
	await expect(activeLinks).toHaveCount(1)
	await expect(activeLinks).toContainText('2×')

	// Marking cooked updates ONLY the targeted second Herb Rice item.
	const markBtn = page.getByRole('button', { name: 'Mark Herb Rice cooked' })
	await hydrated(markBtn)
	const [firstCookedResponse] = await Promise.all([
		page.waitForResponse(
			(res) => res.url().includes('/plan') && res.request().method() === 'POST',
		),
		markBtn.click(),
	])
	expect(firstCookedResponse.ok()).toBe(true)
	await expect(
		page.getByRole('button', { name: 'Mark Herb Rice not cooked' }),
	).toHaveAttribute('aria-pressed', 'true')
	await expect
		.poll(async () => ({
			first: (
				await prisma.mealRecipeItem.findUniqueOrThrow({
					where: { id: firstA!.id },
				})
			).cooked,
			second: (
				await prisma.mealRecipeItem.findUniqueOrThrow({
					where: { id: secondA!.id },
				})
			).cooked,
		}))
		.toEqual({ first: false, second: true })

	// Force a /plan action error and confirm toast feedback is shown.
	await page.route('**/plan.data*', (route) => {
		if (route.request().method() === 'POST') {
			return route.fulfill({ status: 500, body: 'Server error' })
		}
		return route.continue()
	})
	await page.getByRole('button', { name: 'Mark Herb Rice not cooked' }).click()
	await expect(
		page.getByText('Couldn’t update cooked status. Try again.'),
	).toBeVisible()
})

test('iOS 26+ native system timer stays visible app-wide, syncs AlarmKit actions, and falls back on denied', async ({
	page,
	login,
}) => {
	const user = await login()
	const recipe = await prisma.recipe.create({
		data: {
			title: 'Lemon Orzo',
			userId: user.id,
			householdId: user.householdId,
			instructions: {
				create: [
					{ content: 'Simmer for 12 to 15 minutes until tender.', order: 0 },
					{ content: 'Rest for 2 minutes before serving.', order: 1 },
				],
			},
		},
	})

	await page.addInitScript(() => {
		const w = window as unknown as {
			__qmShellCapabilities?: {
				systemTimers: boolean
				systemTimerSync: boolean
			}
			__nextTimerStatus?: 'scheduled' | 'denied' | 'failed'
			__timerPosts?: Array<{ action: string; id: string; seconds?: number }>
			webkit?: {
				messageHandlers?: {
					timer?: { postMessage: (msg: string) => void }
				}
			}
		}
		w.__qmShellCapabilities = { systemTimers: true, systemTimerSync: true }
		w.__nextTimerStatus = 'scheduled'
		w.__timerPosts = []
		w.webkit = {
			messageHandlers: {
				timer: {
					postMessage(raw: string) {
						const parsed = JSON.parse(raw) as {
							action: string
							id: string
							seconds?: number
						}
						w.__timerPosts!.push(parsed)
						if (parsed.action === 'schedule') {
							const status = w.__nextTimerStatus ?? 'scheduled'
							window.setTimeout(() => {
								window.dispatchEvent(
									new CustomEvent('qm:timer-result', {
										detail: { id: parsed.id, status },
									}),
								)
							}, 0)
						}
					},
				},
			},
		}
	})

	await page.goto(`/recipes/${recipe.id}`)
	const rangeCue = page.getByRole('button', { name: 'Start 12 min timer' })
	await hydrated(rangeCue)
	await rangeCue.click()

	// Scheduled natively: tray stays visible with collapsed countdown pill.
	const tray = page.getByTestId('recipe-timer-tray')
	await expect(tray).toBeVisible()
	const summary = tray.getByTestId('recipe-timer-summary')
	await expect(summary).toContainText('Step 1')
	await expect(summary.getByTestId('recipe-timer-countdown')).toHaveText(
		/^(12:00|11:59)$/,
	)

	// Navigating to /shopping keeps the timer tray visible and expanding shows Recipe title.
	await page
		.getByRole('navigation', { name: 'Main' })
		.getByRole('link', { name: 'Shopping' })
		.click()
	await expect(page).toHaveURL(/\/shopping/)
	await expect(tray).toBeVisible()
	await summary.click()
	const pill = tray.getByTestId('recipe-timer-pill').first()
	await expect(pill).toContainText('Step 1 · 12 min')
	await expect(pill).toContainText('Lemon Orzo')

	// Pause posts `pause`, Resume posts `resume`, +1m posts `schedule` with extended seconds.
	await page.evaluate(() => {
		;(window as unknown as { __timerPosts?: unknown[] }).__timerPosts = []
	})
	await pill.getByRole('button', { name: /Pause/ }).click()
	await expect(pill).toHaveAttribute('data-timer-status', 'paused')
	await pill.getByRole('button', { name: /Resume/ }).click()
	await expect(pill).toHaveAttribute('data-timer-status', 'running')
	const parseClock = (text: string) => {
		const [m, s] = text.split(':').map(Number)
		return m! * 60 + s!
	}
	const beforePlusOne = parseClock(
		(await pill.getByTestId('recipe-timer-countdown').textContent()) ?? '0:0',
	)
	await pill.getByRole('button', { name: /Add 1 minute/ }).click()
	await expect
		.poll(async () => {
			const after = parseClock(
				(await pill.getByTestId('recipe-timer-countdown').textContent()) ??
					'0:0',
			)
			return after - beforePlusOne
		})
		.toBeGreaterThanOrEqual(55)
	const actionPosts = await page.evaluate(
		() =>
			(
				window as unknown as {
					__timerPosts?: Array<{
						action: string
						id: string
						seconds?: number
					}>
				}
			).__timerPosts!,
	)
	expect(actionPosts.map((p) => p.action)).toEqual([
		'pause',
		'resume',
		'schedule',
	])
	expect(actionPosts[2]!.seconds).toBeGreaterThanOrEqual(779)
	expect(actionPosts[2]!.seconds).toBeLessThanOrEqual(780)
	const activeId = actionPosts[0]!.id

	// Settle the +1m reschedule result, then simulate alerting via qm:timer-sync.
	await page.evaluate((id) => {
		window.dispatchEvent(
			new CustomEvent('qm:timer-result', {
				detail: { id, status: 'scheduled' },
			}),
		)
		;(window as unknown as { __timerPosts?: unknown[] }).__timerPosts = []
		window.dispatchEvent(
			new CustomEvent('qm:timer-sync', {
				detail: { timers: [{ id, state: 'alerting' }] },
			}),
		)
	}, activeId)
	await expect(pill).toHaveAttribute('data-timer-status', 'done')
	await expect(pill).toContainText('Done')
	await pill.getByRole('button', { name: /^Stop / }).click()
	await expect(tray).toBeHidden()
	const stopPosts = await page.evaluate(
		() =>
			(
				window as unknown as {
					__timerPosts?: Array<{ action: string; id: string }>
				}
			).__timerPosts!,
	)
	expect(stopPosts).toEqual([{ action: 'stop', id: activeId }])

	// Lock Screen cancel via qm:timer-sync [] clears a running native timer.
	await page.goto(`/recipes/${recipe.id}`)
	await hydrated(page.getByRole('button', { name: 'Start 12 min timer' }))
	await page.getByRole('button', { name: 'Start 12 min timer' }).click()
	await expect(tray).toBeVisible()
	await page.evaluate(() => {
		window.dispatchEvent(
			new CustomEvent('qm:timer-sync', { detail: { timers: [] } }),
		)
	})
	await expect(tray).toBeHidden()

	// Denied natively: falls back seamlessly to the in-app web tray without re-posting schedule.
	await page.evaluate(() => {
		const w = window as unknown as {
			__nextTimerStatus?: string
			__timerPosts?: unknown[]
		}
		w.__nextTimerStatus = 'denied'
		w.__timerPosts = []
	})
	await page.getByRole('button', { name: 'Start 2 min timer' }).click()
	await expect(tray).toBeVisible()
	await expect(tray.getByTestId('recipe-timer-summary')).toContainText('Step 2')
	const posts = await page.evaluate(
		() => (window as unknown as { __timerPosts?: unknown[] }).__timerPosts,
	)
	expect(posts).toHaveLength(1)
})

test('TestFlight 01ccf748 backward compat keeps tray visible and maps pause/resume/cancel', async ({
	page,
	login,
}) => {
	const user = await login()
	const recipe = await prisma.recipe.create({
		data: {
			title: 'Herb Pasta',
			userId: user.id,
			householdId: user.householdId,
			instructions: {
				create: [{ content: 'Boil for 8 minutes.', order: 0 }],
			},
		},
	})

	await page.addInitScript(() => {
		const w = window as unknown as {
			__qmShellCapabilities?: { systemTimers: boolean }
			__timerPosts?: Array<{ action: string; id: string; seconds?: number }>
			webkit?: {
				messageHandlers?: {
					timer?: { postMessage: (msg: string) => void }
				}
			}
		}
		// Omit systemTimerSync to emulate TestFlight 01ccf748.
		w.__qmShellCapabilities = { systemTimers: true }
		w.__timerPosts = []
		w.webkit = {
			messageHandlers: {
				timer: {
					postMessage(raw: string) {
						const parsed = JSON.parse(raw) as {
							action: string
							id: string
							seconds?: number
						}
						w.__timerPosts!.push(parsed)
						if (parsed.action === 'schedule') {
							window.setTimeout(() => {
								window.dispatchEvent(
									new CustomEvent('qm:timer-result', {
										detail: { id: parsed.id, status: 'scheduled' },
									}),
								)
							}, 0)
						}
					},
				},
			},
		}
	})

	await page.goto(`/recipes/${recipe.id}`)
	const cue = page.getByRole('button', { name: 'Start 8 min timer' })
	await hydrated(cue)
	await cue.click()

	const tray = page.getByTestId('recipe-timer-tray')
	await expect(tray).toBeVisible()
	await tray.getByTestId('recipe-timer-summary').click()
	const pill = tray.getByTestId('recipe-timer-pill').first()
	await expect(pill).toBeVisible()

	await page.evaluate(() => {
		;(window as unknown as { __timerPosts?: unknown[] }).__timerPosts = []
	})
	await pill.getByRole('button', { name: /Pause/ }).click()
	await expect(pill).toHaveAttribute('data-timer-status', 'paused')
	await pill.getByRole('button', { name: /Resume/ }).click()
	await expect(pill).toHaveAttribute('data-timer-status', 'running')
	await pill.getByRole('button', { name: /Stop/ }).click()
	await expect(tray).toBeHidden()

	const posts = await page.evaluate(
		() =>
			(
				window as unknown as {
					__timerPosts?: Array<{ action: string; id: string }>
				}
			).__timerPosts!,
	)
	expect(posts.map((p) => p.action)).toEqual(['cancel', 'schedule', 'cancel'])
})

test('Single-dish Plan meal uses cook-first layout, Now rail, clears To try on Mark cooked, and preserves Metric cookie across SSR', async ({
	page,
	login,
}) => {
	const user = await login()
	const monday = parseDate('2026-11-30')
	const recipe = await prisma.recipe.create({
		data: {
			title: 'Braised Lentils',
			description: 'A deeply savory weeknight pot.',
			activeTime: 15,
			totalTime: 45,
			yieldAmount: 4,
			yieldLabel: 'servings',
			sourceUrl: 'https://www.example.com/lentils',
			toTry: true,
			userId: user.id,
			householdId: user.householdId,
			ingredients: {
				create: [{ name: 'flour', amount: '1', unit: 'cup', order: 0 }],
			},
			instructions: {
				create: [
					{ content: 'Preheat oven to 325°F.', order: 0 },
					{ content: 'Simmer gently for 20 minutes.', order: 1 },
				],
			},
		},
	})
	const plan = await prisma.mealPlan.create({
		data: { householdId: user.householdId, weekStart: monday },
	})
	const meal = await prisma.meal.create({
		data: {
			mealPlanId: plan.id,
			date: monday,
			order: 0,
			label: 'dinner',
			recipeItems: {
				create: {
					recipeId: recipe.id,
					recipeTitle: recipe.title,
					scaleMultiplier: 1,
					cooked: false,
					order: 0,
				},
			},
		},
		include: { recipeItems: true },
	})
	const item = meal.recipeItems[0]!

	await page.goto(
		`/recipes/${recipe.id}?mealId=${meal.id}&mealItemId=${item.id}`,
	)

	// No MealDishSwitcher for single-dish Meal; compact facts & tucked about section.
	await expect(page.getByTestId('meal-dish-switcher')).toHaveCount(0)
	await expect(page.getByTestId('recipe-facts-compact')).toBeVisible()
	await expect(page.getByTestId('recipe-plan-about')).toContainText(
		'A deeply savory weeknight pot.',
	)
	await expect(
		page.getByTestId('recipe-plan-about').getByRole('link', {
			name: 'example.com',
		}),
	).toBeVisible()
	// Favorite button exposes aria-pressed.
	await expect(
		page.locator('[data-nav-bar]').getByRole('button', {
			name: 'Add to favorites',
		}),
	).toHaveAttribute('aria-pressed', 'false')

	// Toggle Metric -> reload SSR HTML renders 165°C with exact 325°F original alternate.
	const metricChip = page.getByRole('button', { name: 'Metric' })
	await hydrated(metricChip)
	await metricChip.click()
	await expect(metricChip).toHaveAttribute('aria-pressed', 'true')
	const ssrHtml = await (
		await page.request.get(
			`/recipes/${recipe.id}?mealId=${meal.id}&mealItemId=${item.id}`,
		)
	).text()
	expect(ssrHtml).toContain('165°C')
	expect(ssrHtml).toContain('325°F')
	await page.reload()
	const tempCue = page.getByRole('button', {
		name: '165°C, converts to 325°F',
	})
	await hydrated(tempCue)
	await expect(tempCue).toBeVisible()
	await tempCue.press('Enter')
	await expect(page.getByTestId('inline-temperature-alt')).toHaveText('(325°F)')

	// Checking step 1 activates the quiet "Now" left rail on step 2.
	const step1 = page.locator('[data-step-id]').nth(0)
	const step2 = page.locator('[data-step-id]').nth(1)
	await step1.getByRole('checkbox').click()
	await expect(step2).toHaveAttribute('data-current-step', 'true')
	await expect(step2.getByRole('checkbox')).toHaveAttribute(
		'aria-current',
		'step',
	)

	// Mark cooked from the Finish bar clears To try and shows the combined toast.
	await page
		.getByTestId('cooking-finish-actions')
		.getByRole('button', { name: 'Mark Braised Lentils cooked' })
		.click()
	await expect(
		page.getByText('Marked cooked · removed from To try'),
	).toBeVisible()
	await expect
		.poll(() =>
			prisma.recipe
				.findUniqueOrThrow({
					where: { id: recipe.id },
					select: { toTry: true },
				})
				.then((r) => r.toTry),
		)
		.toBe(false)
})

test('Household Menu Recipe links pass menuId/menuItemId and render sibling switcher with dish note', async ({
	page,
	login,
}) => {
	const user = await login()
	const soup = await prisma.recipe.create({
		data: {
			title: 'Carrot Soup',
			userId: user.id,
			householdId: user.householdId,
		},
	})
	const bread = await prisma.recipe.create({
		data: {
			title: 'Garlic Flatbread',
			userId: user.id,
			householdId: user.householdId,
		},
	})
	const menu = await prisma.menu.create({
		data: {
			title: 'Cozy Friday',
			titleKey: 'cozy friday',
			householdId: user.householdId,
			sections: {
				create: {
					name: null,
					order: 0,
					items: {
						create: [
							{
								kind: 'recipe',
								order: 0,
								recipeId: soup.id,
								recipeTitle: soup.title,
								scaleMultiplier: 1.5,
								note: 'Serve warm with yogurt',
							},
							{
								kind: 'recipe',
								order: 1,
								recipeId: bread.id,
								recipeTitle: bread.title,
								scaleMultiplier: 1,
							},
						],
					},
				},
			},
		},
		include: {
			sections: { include: { items: { orderBy: { order: 'asc' } } } },
		},
	})
	const soupItem = menu.sections[0]!.items[0]!

	await page.goto(`/recipes/menus/${menu.id}`)
	const soupLink = page.getByRole('link', { name: /Carrot Soup/ })
	await hydrated(soupLink)
	await expect(soupLink).toHaveAttribute(
		'href',
		`/recipes/${soup.id}?scale=1.5&menuId=${menu.id}&menuItemId=${soupItem.id}`,
	)
	await soupLink.click()

	const switcher = page.getByTestId('menu-dish-switcher')
	await expect(switcher).toBeVisible()
	await expect(
		switcher.getByRole('link', { name: /Carrot Soup/ }),
	).toHaveAttribute('aria-current', 'page')
	await expect(page.getByTestId('menu-dish-note')).toHaveText(
		'Serve warm with yogurt',
	)
	await switcher.getByRole('link', { name: /Garlic Flatbread/ }).click()
	await expect(page).toHaveURL(
		new RegExp(`/recipes/${bread.id}\\?menuId=${menu.id}&menuItemId=`),
	)
})
