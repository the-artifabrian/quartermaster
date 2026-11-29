import { type Locator, type Page } from '@playwright/test'
import {
	addDaysUTC,
	formatWeekRange,
	getWeekStart,
	serializeDate,
} from '#app/utils/date.ts'
import { prisma } from '#app/utils/db.server.ts'
import {
	browserToday,
	expect,
	hydrated,
	test,
} from '#tests/playwright-utils.ts'

const LONG =
	'Slow-roasted tomato and white bean soup with crispy sage and garlic toast'

/**
 * Today's week:
 * - Monday: a Dinner of Miso Soup and Steamed Rice, then a Meal with no label
 *   of a long-named soup and Rice.
 * - Tuesday: a Meal with no label of Lentil Stew alone.
 * - Wednesday: a typed Meal with no label.
 * - Thursday: a Meal with no label but 4 guests, of Rice.
 * The rest of the week is empty, so its height doesn't depend on today.
 */
async function seedWeek(user: { id: string; householdId: string }) {
	const recipe = (title: string) =>
		prisma.recipe.create({
			data: { title, userId: user.id, householdId: user.householdId },
		})
	const [miso, steamed, soup, rice, stew] = [
		await recipe('Miso Soup'),
		await recipe('Steamed Rice'),
		await recipe(LONG),
		await recipe('Rice'),
		await recipe('Lentil Stew'),
	]
	await recipe('Tofu Salad')
	const weekStart = getWeekStart(browserToday())
	const items = (list: Array<{ id: string; title: string }>) => ({
		create: list.map((r, order) => ({
			recipeId: r.id,
			recipeTitle: r.title,
			order,
		})),
	})
	await prisma.mealPlan.create({
		data: {
			householdId: user.householdId,
			weekStart,
			meals: {
				create: [
					{
						date: weekStart,
						order: 0,
						label: 'dinner',
						recipeItems: items([miso, steamed]),
					},
					{ date: weekStart, order: 1, recipeItems: items([soup, rice]) },
					{
						date: addDaysUTC(weekStart, 1),
						order: 0,
						recipeItems: items([stew]),
					},
					{
						date: addDaysUTC(weekStart, 2),
						order: 0,
						genericText: 'Leftovers',
					},
					{
						date: addDaysUTC(weekStart, 3),
						order: 0,
						guestCount: 4,
						recipeItems: items([rice]),
					},
				],
			},
		},
	})
	return `/plan?weekStart=${serializeDate(weekStart)}`
}

async function open(page: Page, url: string) {
	await page.goto(url)
	const agenda = page.getByTestId('desktop-plan')
	await hydrated(agenda)
	await page.evaluate(() => document.fonts.ready)
	return agenda
}

async function rect(locator: Locator) {
	await expect(locator).toBeVisible()
	return (await locator.boundingBox())!
}

const middle = (box: { y: number; height: number }) => box.y + box.height / 2

/** The colour a theme token resolves to where `scope` sits. */
async function tokenColor(scope: Locator, token: string) {
	return scope.evaluate((element, token) => {
		const probe = document.createElement('span')
		probe.style.color = `var(${token})`
		element.append(probe)
		const color = getComputedStyle(probe).color
		probe.remove()
		return color
	}, token)
}

/** A control's tap area: its box, grown by a `::before` that takes taps. */
async function tapArea(locator: Locator) {
	return locator.evaluate((element) => {
		const box = element.getBoundingClientRect()
		const before = getComputedStyle(element, '::before')
		const grows = before.content !== 'none' && before.display !== 'none'
		const top = grows ? parseFloat(before.top) || 0 : 0
		const left = grows ? parseFloat(before.left) || 0 : 0
		return {
			width: box.width - 2 * left,
			height: box.height - 2 * top,
		}
	})
}

/** The seeded Meals, found by id: an open picker lists other names. */
async function meals(agenda: Locator) {
	const find = async (title: string) => {
		const id = (await agenda
			.locator('[data-meal-id]', {
				has: agenda.page().getByRole('link', { name: title, exact: true }),
			})
			.first()
			.getAttribute('data-meal-id'))!
		return { id, meal: agenda.locator(`[data-meal-id="${id}"]`) }
	}
	const dinner = await find('Miso Soup')
	const bare = await find(LONG)
	const lone = await find('Lentil Stew')
	return {
		dinnerId: dinner.id,
		dinner: dinner.meal,
		bareId: bare.id,
		bare: bare.meal,
		loneId: lone.id,
		lone: lone.meal,
		typed: agenda.locator('[data-meal-id]', { hasText: 'Leftovers' }),
		guests: agenda.locator('[data-meal-id]', { hasText: '4 guests' }),
	}
}

const plusOf = (meal: Locator) =>
	meal.getByRole('button', { name: /^Add Recipe to / })
const dotsOf = (meal: Locator) =>
	meal.getByRole('button', { name: /^Meal actions for / })
const cookedOf = (meal: Locator) =>
	meal.getByRole('button', { name: /^Mark .* cooked$/ })

async function expectControlsOnLabelLine(meal: Locator) {
	const plus = await rect(plusOf(meal))
	const dots = await rect(dotsOf(meal))
	const firstDish = await rect(cookedOf(meal).first())
	// Beside the dots, on the line above the first dish.
	expect(Math.abs(middle(plus) - middle(dots))).toBeLessThanOrEqual(1)
	expect(plus.x + plus.width).toBeLessThan(dots.x)
	expect(plus.y + plus.height).toBeLessThanOrEqual(firstDish.y + 1)
}

/** The + and the dots end the Meal's first dish row, after its scale field. */
async function expectControlsOnFirstDish(meal: Locator) {
	const plus = await rect(plusOf(meal))
	const dots = await rect(dotsOf(meal))
	const firstDish = await rect(cookedOf(meal).first())
	const field = await rect(
		meal.getByRole('textbox', { name: 'Scale multiplier' }).first(),
	)
	const top = await rect(meal)
	const firstTitle = await rect(meal.locator('h4').first())
	for (const control of [plus, dots]) {
		expect(Math.abs(middle(control) - middle(firstDish))).toBeLessThanOrEqual(1)
	}
	expect(plus.x).toBeGreaterThan(field.x + field.width)
	expect(dots.x).toBeGreaterThan(plus.x + plus.width)
	// No line above the dish: the Meal starts at its first row.
	expect(firstTitle.y - top.y).toBeLessThanOrEqual(8)
}

async function itemTitles(mealId: string) {
	const items = await prisma.mealRecipeItem.findMany({
		where: { mealId },
		orderBy: { order: 'asc' },
		select: { recipeTitle: true },
	})
	return items.map((item) => item.recipeTitle)
}

/** Tabs once and checks where focus landed. */
async function tabTo(page: Page, control: Locator) {
	await page.keyboard.press('Tab')
	await expect(control).toBeFocused()
}

/** Picks `title` in an open picker by keyboard. */
async function pickByKeyboard(page: Page, meal: Locator, title: string) {
	await expect(meal.getByPlaceholder('Search Recipes…')).toBeFocused()
	await page.keyboard.type(title)
	const option = meal.getByRole('button', { name: new RegExp(title) })
	for (let i = 0; i < 4; i++) {
		if (await option.evaluate((el) => el === document.activeElement)) break
		await page.keyboard.press('Tab')
	}
	await expect(option).toBeFocused()
	await page.keyboard.press('Enter')
}

test.describe('the desktop agenda with a mouse', () => {
	test.use({ viewport: { width: 1295, height: 900 }, hasTouch: false })

	test('keeps a labelled Meal’s + and dots on its label line, and the + adds by mouse', async ({
		page,
		login,
	}) => {
		const user = await login()
		const agenda = await open(page, await seedWeek(user))
		const { dinner, dinnerId, guests } = await meals(agenda)
		await expectControlsOnLabelLine(dinner)
		// Guests are something to show, so that Meal keeps its line too.
		await expectControlsOnLabelLine(guests)
		await expect(agenda.getByText('Add Recipe', { exact: true })).toHaveCount(0)

		// The picker opens under the Meal's dishes, and closing it hands focus
		// back to the +.
		const plus = plusOf(dinner)
		await plus.click()
		const search = dinner.getByPlaceholder('Search Recipes…')
		const lastDish = await rect(
			dinner.getByRole('link', { name: 'Steamed Rice' }),
		)
		expect((await rect(search)).y).toBeGreaterThan(lastDish.y + lastDish.height)
		await expect(page.getByRole('dialog')).toHaveCount(0)
		// Pressing the + again keeps the picker and what was typed in it.
		await search.fill('Tof')
		await plus.click()
		await expect(search).toBeFocused()
		await expect(search).toHaveValue('Tof')
		await dinner.getByRole('button', { name: 'Close picker' }).click()
		await expect(plus).toBeFocused()
		await plus.click()
		await dinner.getByRole('button', { name: /Tofu Salad/ }).click()
		await expect
			.poll(() => itemTitles(dinnerId))
			.toEqual(['Miso Soup', 'Steamed Rice', 'Tofu Salad'])

		// By keyboard the + and the dots come first in a labelled Meal.
		await dinner.focus()
		await tabTo(page, plus)
		await tabTo(page, dotsOf(dinner))
		await tabTo(page, cookedOf(dinner).first())
	})

	test('puts the + and dots of a Meal with no label at the end of its first dish row, and the + adds by mouse and keyboard', async ({
		page,
		login,
	}) => {
		const user = await login()
		const agenda = await open(page, await seedWeek(user))
		const { lone, loneId, bare, bareId, typed } = await meals(agenda)
		await expectControlsOnFirstDish(lone)
		// With two dishes they go on the first one.
		await expectControlsOnFirstDish(bare)
		// A typed Meal has only the dots, on its row.
		await expect(plusOf(typed)).toHaveCount(0)
		const typedDots = await rect(dotsOf(typed))
		const typedCircle = await rect(cookedOf(typed))
		expect(
			Math.abs(middle(typedDots) - middle(typedCircle)),
		).toBeLessThanOrEqual(1)

		// By mouse.
		await plusOf(lone).click()
		const search = lone.getByPlaceholder('Search Recipes…')
		expect((await rect(search)).y).toBeGreaterThan(
			middle(await rect(cookedOf(lone).first())),
		)
		await lone.getByRole('button', { name: /Tofu Salad/ }).click()
		await expect(plusOf(lone)).toBeFocused()
		await expect
			.poll(() => itemTitles(loneId))
			.toEqual(['Lentil Stew', 'Tofu Salad'])

		// By keyboard: the dish, its scale field, its trash, then the + and
		// the dots.
		await bare.focus()
		await tabTo(page, bare.getByRole('button', { name: `Mark ${LONG} cooked` }))
		await tabTo(page, bare.getByRole('link', { name: LONG }))
		await tabTo(
			page,
			bare.getByRole('textbox', { name: 'Scale multiplier' }).first(),
		)
		await tabTo(
			page,
			bare.getByRole('button', { name: `Remove ${LONG} from this Meal` }),
		)
		await tabTo(page, plusOf(bare))
		await tabTo(page, dotsOf(bare))
		await tabTo(page, bare.getByRole('button', { name: 'Mark Rice cooked' }))
		await page.keyboard.press('Shift+Tab')
		await page.keyboard.press('Shift+Tab')
		await expect(plusOf(bare)).toBeFocused()
		await page.keyboard.press('Enter')
		await pickByKeyboard(page, bare, 'Tofu Salad')
		await expect
			.poll(() => itemTitles(bareId))
			.toEqual([LONG, 'Rice', 'Tofu Salad'])
		// Edit details opens above the dishes, and a save that gives the Meal a
		// label closes it and brings the label line.
		await dotsOf(lone).click()
		await page.getByRole('menuitem', { name: 'Edit details' }).click()
		const label = lone.getByLabel('Label')
		expect((await rect(label)).y).toBeLessThan(
			(await rect(cookedOf(lone).first())).y,
		)
		await label.selectOption('lunch')
		await lone.getByRole('button', { name: 'Save' }).click()
		await expect(label).toHaveCount(0)
		await expectControlsOnLabelLine(lone)
	})

	test('moves the + and dots to the next dish while a removed first dish waits for Undo', async ({
		page,
		login,
	}) => {
		const user = await login()
		const agenda = await open(page, await seedWeek(user))
		const { bare, bareId } = await meals(agenda)
		const onRow = async (title: string) => {
			const circle = middle(
				await rect(bare.getByRole('button', { name: `Mark ${title} cooked` })),
			)
			for (const control of [plusOf(bare), dotsOf(bare)]) {
				expect(
					Math.abs(middle(await rect(control)) - circle),
				).toBeLessThanOrEqual(1)
			}
		}
		await onRow(LONG)
		// Hold the week's reload, so the removed dish is still in the page's
		// data, only hidden, as it is until the reload lands.
		let release = () => {}
		const held = new Promise<void>((resolve) => (release = resolve))
		await page.route(/\/plan\.data/, async (route) => {
			await held
			await route.continue()
		})
		await bare
			.getByRole('button', { name: `Remove ${LONG} from this Meal` })
			.click()
		await expect(bare.getByRole('link', { name: LONG })).toBeHidden()
		// The removed row collapses first.
		await expect(() => onRow('Rice')).toPass()
		release()
		await expect.poll(() => itemTitles(bareId)).toEqual(['Rice'])
		await expect(() => onRow('Rice')).toPass()
		await page.getByRole('button', { name: 'Undo' }).click()
		await expect(bare.getByRole('link', { name: LONG })).toBeVisible()
		await expect(() => onRow(LONG)).toPass()
		await expect.poll(() => itemTitles(bareId)).toEqual([LONG, 'Rice'])
	})

	test('shows the trash muted until a pointer or the keyboard reaches it, and it still removes', async ({
		page,
		login,
	}) => {
		const user = await login()
		const agenda = await open(page, await seedWeek(user))
		const { dinner, dinnerId } = await meals(agenda)
		const trash = dinner.getByRole('button', {
			name: 'Remove Steamed Rice from this Meal',
		})
		const muted = await tokenColor(agenda, '--muted-foreground')
		const red = await tokenColor(agenda, '--foreground-destructive')
		expect(muted).not.toBe(red)
		await expect(trash).toHaveCSS('color', muted)
		await trash.hover()
		await expect(trash).toHaveCSS('color', red)
		await page.mouse.move(0, 0)
		await expect(trash).toHaveCSS('color', muted)
		// Reached by Tab from the dish's scale field.
		await dinner
			.getByRole('textbox', { name: 'Scale multiplier' })
			.nth(1)
			.focus()
		await page.keyboard.press('Tab')
		await expect(trash).toBeFocused()
		await expect(trash).toHaveCSS('color', red)
		await page.keyboard.press('Enter')
		await expect(
			dinner.getByRole('link', { name: 'Steamed Rice' }),
		).toBeHidden()
		await expect
			.poll(() => itemTitles(dinnerId), { timeout: 15_000 })
			.toEqual(['Miso Soup'])
	})

	test('keeps a seeded week within its height', async ({ page, login }) => {
		const user = await login()
		const agenda = await open(page, await seedWeek(user))
		const { height } = await rect(agenda)
		expect(height).toBeGreaterThanOrEqual(WEEK_MIN)
		expect(height).toBeLessThanOrEqual(WEEK_MAX)
	})
})

/** The seeded week's height in px: about 722 with a mouse. */
const WEEK_MIN = 705
const WEEK_MAX = 740

for (const [width, touch] of [
	[1280, false],
	[1024, false],
	[1024, true],
	[800, false],
	[800, true],
	[768, true],
] as const) {
	test.describe(`the desktop agenda at ${width}px${touch ? ' on a touch screen' : ''}`, () => {
		test.use({
			// The window is 15px wider than the layout, for the scrollbar.
			viewport: { width: width + 15, height: 900 },
			hasTouch: touch,
		})

		test('lines up the scale fields, and the trash and dots, down the week', async ({
			page,
			login,
		}) => {
			const user = await login()
			const agenda = await open(page, await seedWeek(user))
			expect(
				await page.evaluate(() => matchMedia('(pointer: coarse)').matches),
			).toBe(touch)
			const { dinner, bare, lone, typed, guests } = await meals(agenda)
			const monday = agenda.locator('section').first()
			const cell = await rect(monday.locator(':scope > div').nth(1))
			// The day's Meals stop at 640px, or at the column on a narrower
			// screen.
			expect(cell.width).toBe(Math.min(640, width - 64 - 120))

			// Every scale field in the week shares one left edge.
			const fields = agenda.locator(
				'label:has(input[aria-label="Scale multiplier"])',
			)
			await expect(fields).toHaveCount(6)
			const lefts = new Set<number>()
			for (const field of await fields.all()) {
				const box = await rect(field)
				lefts.add(Math.round(box.x))
				expect(box.x + box.width).toBeLessThanOrEqual(cell.x + cell.width)
			}
			expect([...lefts]).toHaveLength(1)
			const fieldLeft = [...lefts][0]!

			// The dots of every Meal and the trashes under them share one right
			// edge, on the content edge.
			const edge = cell.x + cell.width
			const glyphs = await Promise.all(
				[dinner, bare, lone, typed, guests].map(async (meal) => {
					const svg = await rect(dotsOf(meal).locator('svg'))
					return svg.x + svg.width
				}),
			)
			for (const trash of await dinner
				.getByRole('button', { name: /^Remove / })
				.all()) {
				const svg = await rect(trash.locator('svg'))
				glyphs.push(svg.x + svg.width)
			}
			expect(glyphs).toHaveLength(7)
			for (const right of glyphs) expect(Math.abs(right - edge)).toBeLessThan(1)
			// The + glyphs share one edge too.
			const pluses = await Promise.all(
				[dinner, bare, lone, guests].map(async (meal) => {
					const svg = await rect(plusOf(meal).locator('svg'))
					return Math.round(svg.x + svg.width)
				}),
			)
			expect(new Set(pluses).size).toBe(1)
			// Where the + and dots end the first dish row, the Meal's trashes
			// take the slot before the +, one under the other.
			const bareTrash = await Promise.all(
				(await bare.getByRole('button', { name: /^Remove / }).all()).map(
					async (trash) => rect(trash),
				),
			)
			expect(bareTrash).toHaveLength(2)
			expect(Math.abs(bareTrash[0]!.x - bareTrash[1]!.x)).toBeLessThan(1)
			const barePlus = await rect(plusOf(bare))
			expect(bareTrash[0]!.x + bareTrash[0]!.width).toBeLessThan(barePlus.x)
			expect(bareTrash[0]!.x).toBeGreaterThan(fieldLeft)

			// A name's last letter to its field, in px.
			const gapAfter = (title: string) =>
				monday.getByText(title, { exact: true }).evaluate((span, left) => {
					const range = document.createRange()
					range.selectNodeContents(span)
					const rights = [...range.getClientRects()].map((r) => r.right)
					return left - Math.max(...rights)
				}, fieldLeft)
			const [low, high] = SHORT_GAP[`${width}${touch ? ' touch' : ''}`]!
			const short = await gapAfter('Miso Soup')
			expect(short).toBeGreaterThanOrEqual(low)
			expect(short).toBeLessThanOrEqual(high)
			// A long name wraps before it reaches the field.
			expect(await gapAfter(LONG)).toBeGreaterThanOrEqual(8)
		})

		if (touch) {
			test('gives the column’s controls 44px taps, and the + adds a Recipe to a Meal with no label', async ({
				page,
				login,
			}) => {
				const user = await login()
				const agenda = await open(page, await seedWeek(user))
				const { dinner, lone, loneId } = await meals(agenda)
				for (const control of [
					plusOf(lone),
					dotsOf(lone),
					plusOf(dinner),
					dotsOf(dinner),
					dinner.getByRole('button', { name: /^Remove / }).first(),
				]) {
					const area = await tapArea(control)
					expect(area.width).toBeGreaterThanOrEqual(44)
					expect(area.height).toBeGreaterThanOrEqual(44)
				}
				const addMeal = agenda.getByRole('button', { name: /^Add Meal to / })
				for (const button of await addMeal.all()) {
					expect((await rect(button)).height).toBeGreaterThanOrEqual(44)
				}
				// A tap opens the picker in place, not a sheet.
				await plusOf(lone).tap()
				await expect(lone.getByPlaceholder('Search Recipes…')).toBeVisible()
				await expect(page.getByRole('dialog')).toHaveCount(0)
				await lone.getByRole('button', { name: /Tofu Salad/ }).tap()
				await expect
					.poll(() => itemTitles(loneId))
					.toEqual(['Lentil Stew', 'Tofu Salad'])
			})
		}
	})
}

/** The distance from "Miso Soup" to its scale field, allowed per width. */
const SHORT_GAP: Record<string, [number, number]> = {
	1280: [385, 400],
	1024: [385, 400],
	'1024 touch': [350, 370],
	800: [360, 380],
	'800 touch': [325, 345],
	'768 touch': [295, 315],
}

/** The week picker's controls on the title row. */
async function weekPicker(page: Page) {
	await hydrated(page.getByTestId('desktop-plan'))
	await page.evaluate(() => document.fonts.ready)
	const header = page.locator('[data-plan-header]')
	return {
		title: header.getByRole('heading', { level: 1, name: 'Plan' }),
		previous: header.getByRole('link', { name: 'Previous week' }),
		next: header.getByRole('link', { name: 'Next week' }),
		thisWeek: header.getByRole('link', { name: 'This week' }),
		range: header.locator('p', { hasText: '–' }),
	}
}

for (const [width, touch] of [
	[1280, false],
	[768, false],
	[768, true],
] as const) {
	test.describe(`the week picker at ${width}px${touch ? ' on a touch screen' : ''}`, () => {
		test.use({ viewport: { width: width + 15, height: 900 }, hasTouch: touch })

		test('sits at the right end of the title row, and its chevrons change the week', async ({
			page,
			login,
		}) => {
			await login()
			const today = browserToday()
			const weekStart = getWeekStart(today)
			// The longest range there is: a later week across a new year, with
			// the year.
			let crossing = addDaysUTC(weekStart, 7)
			while (
				crossing.getUTCFullYear() === addDaysUTC(crossing, 6).getUTCFullYear()
			) {
				crossing = addDaysUTC(crossing, 7)
			}
			const range = (start: Date) =>
				formatWeekRange(start, serializeDate(today))
			const url = (start: Date) =>
				new RegExp(`weekStart=${serializeDate(start)}$`)
			await page.goto(`/plan?weekStart=${serializeDate(crossing)}`)
			const picker = await weekPicker(page)
			const title = await rect(picker.title)
			const content = await rect(page.getByTestId('desktop-plan'))
			const parts = [
				picker.thisWeek,
				picker.previous,
				picker.range,
				picker.next,
			]
			const boxes = await Promise.all(parts.map(rect))
			// One row, in order, after the title, ending on the content edge.
			for (const box of boxes) {
				expect(Math.abs(middle(box) - middle(title))).toBeLessThanOrEqual(3)
			}
			for (let i = 1; i < boxes.length; i++) {
				expect(boxes[i]!.x).toBeGreaterThanOrEqual(
					boxes[i - 1]!.x + boxes[i - 1]!.width - 1,
				)
			}
			expect(boxes[0]!.x).toBeGreaterThan(title.x + title.width)
			const nextGlyph = await rect(picker.next.locator('svg'))
			expect(
				Math.abs(nextGlyph.x + nextGlyph.width - (content.x + content.width)),
			).toBeLessThan(1)
			await expect(picker.range).toHaveText(range(crossing))
			expect(range(crossing)).toMatch(/^Dec \d+ – Jan \d+, \d{4}$/)
			await expect(picker.range).toHaveCSS('font-size', '20px')
			expect(boxes[2]!.height).toBeLessThan(32)
			for (const control of [picker.previous, picker.next, picker.thisWeek]) {
				const box = await rect(control)
				expect(box.height).toBeGreaterThanOrEqual(touch ? 44 : 36)
				if (control !== picker.thisWeek) expect(box.width).toBe(44)
			}

			// The chevrons change the week, and "This week" goes back to it.
			const after = addDaysUTC(crossing, 7)
			const before = addDaysUTC(crossing, -7)
			await picker.next.click()
			await expect(page).toHaveURL(url(after))
			await expect(picker.range).toHaveText(range(after))
			await picker.previous.click()
			await expect(page).toHaveURL(url(crossing))
			await picker.previous.click()
			await expect(page).toHaveURL(url(before))
			await expect(picker.range).toHaveText(range(before))
			await picker.thisWeek.click()
			await expect(page).toHaveURL(/\/plan$/)
			await expect(picker.thisWeek).toHaveCount(0)
			await expect(
				page
					.getByTestId('desktop-plan')
					.locator('section')
					.first()
					.getByRole('button', { name: /^Add Meal to / }),
			).toHaveAccessibleName(new RegExp(`${weekStart.getUTCDate()}$`))
		})
	})
}

test.describe('an empty day', () => {
	test('shows only Add Meal in the desktop agenda', async ({ page, login }) => {
		await page.setViewportSize({ width: 1295, height: 900 })
		await login()
		const agenda = await open(page, '/plan')
		const days = agenda.locator(':scope > section')
		await expect(days).toHaveCount(7)
		for (const day of await days.all()) {
			await expect(day.locator(':scope > div').nth(1)).toHaveText('Add Meal')
		}
		await days
			.first()
			.getByRole('button', { name: /^Add Meal to / })
			.click()
		await expect(
			agenda.getByRole('region', { name: /^Add Meal for / }),
		).toBeVisible()
	})

	test('keeps “Nothing planned” on a phone', async ({ page, login }) => {
		await page.setViewportSize({ width: 390, height: 844 })
		await login()
		await page.goto('/plan')
		const day = page.getByTestId('mobile-plan')
		await hydrated(day)
		await expect(
			day.getByText('Nothing planned', { exact: true }),
		).toBeVisible()
		await expect(
			day.getByText('Tap + to plan a Recipe, Menu, or note.'),
		).toBeVisible()
	})
})
