import { type Locator, type Page } from '@playwright/test'
import { getWeekStart, serializeDate } from '#app/utils/date.ts'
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
 * Today's week with two Meals on its Monday: a Dinner of Miso Soup and
 * Steamed Rice, then a Meal with no label of a long-named soup and Rice.
 * Every other day is empty, so the week's height doesn't depend on today.
 */
async function seedWeek(user: { id: string; householdId: string }) {
	const recipe = (title: string) =>
		prisma.recipe.create({
			data: { title, userId: user.id, householdId: user.householdId },
		})
	const [miso, steamed, soup, rice] = [
		await recipe('Miso Soup'),
		await recipe('Steamed Rice'),
		await recipe(LONG),
		await recipe('Rice'),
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

/** The two seeded Meals, found by id: an open picker lists other names. */
async function meals(agenda: Locator) {
	const id = async (title: string) =>
		(await agenda
			.locator('[data-meal-id]', {
				has: agenda.page().getByRole('link', { name: title, exact: true }),
			})
			.getAttribute('data-meal-id'))!
	const dinnerId = await id('Miso Soup')
	const bareId = await id(LONG)
	return {
		dinnerId,
		bareId,
		dinner: agenda.locator(`[data-meal-id="${dinnerId}"]`),
		bare: agenda.locator(`[data-meal-id="${bareId}"]`),
	}
}

async function expectPlusOnLabelLine(meal: Locator) {
	const plus = await rect(meal.getByRole('button', { name: /^Add Recipe to / }))
	const dots = await rect(
		meal.getByRole('button', { name: /^Meal actions for / }),
	)
	const firstDish = await rect(
		meal.getByRole('button', { name: /^Mark .* cooked$/ }).first(),
	)
	// Beside the dots, on the line above the first dish.
	expect(
		Math.abs(plus.y + plus.height / 2 - (dots.y + dots.height / 2)),
	).toBeLessThanOrEqual(1)
	expect(plus.x + plus.width).toBeLessThan(dots.x)
	expect(dots.x - (plus.x + plus.width)).toBeLessThanOrEqual(12)
	expect(plus.y + plus.height).toBeLessThanOrEqual(firstDish.y + 1)
}

async function itemTitles(mealId: string) {
	const items = await prisma.mealRecipeItem.findMany({
		where: { mealId },
		orderBy: { order: 'asc' },
		select: { recipeTitle: true },
	})
	return items.map((item) => item.recipeTitle)
}

test.describe('the desktop agenda with a mouse', () => {
	test.use({ viewport: { width: 1295, height: 900 }, hasTouch: false })

	test('puts Add Recipe on every Meal’s label line, and it adds by mouse and by keyboard', async ({
		page,
		login,
	}) => {
		const user = await login()
		const agenda = await open(page, await seedWeek(user))
		const { dinner, bare, dinnerId, bareId } = await meals(agenda)
		await expectPlusOnLabelLine(dinner)
		// A Meal with no label still has the line, for the + and the dots.
		await expectPlusOnLabelLine(bare)
		await expect(agenda.getByText('Add Recipe', { exact: true })).toHaveCount(0)

		// By mouse: the picker opens under the Meal's dishes, and closing it
		// hands focus back to the +.
		const plus = dinner.getByRole('button', { name: /^Add Recipe to / })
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

		// By keyboard: the + is the first stop in a Meal, before its dots.
		await bare.focus()
		await page.keyboard.press('Tab')
		const barePlus = bare.getByRole('button', { name: /^Add Recipe to / })
		await expect(barePlus).toBeFocused()
		await page.keyboard.press('Tab')
		await expect(
			bare.getByRole('button', { name: /^Meal actions for / }),
		).toBeFocused()
		await page.keyboard.press('Shift+Tab')
		await page.keyboard.press('Enter')
		await expect(bare.getByPlaceholder('Search Recipes…')).toBeFocused()
		await page.keyboard.type('Tofu')
		const option = bare.getByRole('button', { name: /Tofu Salad/ })
		for (let i = 0; i < 4; i++) {
			if (await option.evaluate((el) => el === document.activeElement)) break
			await page.keyboard.press('Tab')
		}
		await expect(option).toBeFocused()
		await page.keyboard.press('Enter')
		await expect
			.poll(() => itemTitles(bareId))
			.toEqual([LONG, 'Rice', 'Tofu Salad'])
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
		// Two Meals of two Recipes on one day, six empty days.
		expect(height).toBeGreaterThanOrEqual(WEEK_MIN)
		expect(height).toBeLessThanOrEqual(WEEK_MAX)
	})
})

/** The seeded week's height in px: about 711 at these widths. */
const WEEK_MIN = 690
const WEEK_MAX = 730

for (const [width, touch] of [
	[1280, false],
	[1024, false],
	[1024, true],
	[800, false],
	[800, true],
] as const) {
	test.describe(`the desktop agenda at ${width}px${touch ? ' on a touch screen' : ''}`, () => {
		test.use({
			// The window is 15px wider than the layout, for the scrollbar.
			viewport: { width: width + 15, height: 900 },
			hasTouch: touch,
		})

		test('keeps each scale field close to its name, in one column per day', async ({
			page,
			login,
		}) => {
			const user = await login()
			const agenda = await open(page, await seedWeek(user))
			expect(
				await page.evaluate(() => matchMedia('(pointer: coarse)').matches),
			).toBe(touch)
			const monday = agenda.locator('section').first()
			const cell = await rect(monday.locator(':scope > div').nth(1))
			// The day's Meals stop at 640px, or at the column on a narrower
			// screen.
			expect(cell.width).toBe(Math.min(640, width - 64 - 120))
			const fields = monday.locator(
				'label:has(input[aria-label="Scale multiplier"])',
			)
			await expect(fields).toHaveCount(4)
			const lefts = new Set<number>()
			for (const field of await fields.all()) {
				const box = await rect(field)
				lefts.add(Math.round(box.x))
				expect(box.x + box.width).toBeLessThanOrEqual(cell.x + cell.width)
			}
			// The Meal with no label shares the Dinner's column.
			expect([...lefts]).toHaveLength(1)
			const fieldLeft = [...lefts][0]!
			// A name's last letter to its field, in px.
			const gapAfter = (title: string) =>
				monday.getByText(title, { exact: true }).evaluate((span, left) => {
					const range = document.createRange()
					range.selectNodeContents(span)
					const rights = [...range.getClientRects()].map((r) => r.right)
					return left - Math.max(...rights)
				}, fieldLeft)
			const short = await gapAfter('Miso Soup')
			expect(short).toBeGreaterThanOrEqual(SHORT_GAP[width]![0])
			expect(short).toBeLessThanOrEqual(SHORT_GAP[width]![1])
			// A long name wraps before it reaches the field.
			expect(await gapAfter(LONG)).toBeGreaterThanOrEqual(8)
			if (touch) {
				const plus = monday
					.getByRole('button', { name: /^Add Recipe to / })
					.first()
				const area = await tapArea(plus)
				expect(area.width).toBeGreaterThanOrEqual(44)
				expect(area.height).toBeGreaterThanOrEqual(44)
				const addMeal = await rect(
					monday.getByRole('button', { name: /^Add Meal to / }),
				)
				expect(addMeal.height).toBeGreaterThanOrEqual(44)
				// A tap opens the picker in place, not a sheet.
				await plus.tap()
				await expect(monday.getByPlaceholder('Search Recipes…')).toBeVisible()
				await expect(page.getByRole('dialog')).toHaveCount(0)
			}
		})
	})
}

/** The distance from "Miso Soup" to its scale field, allowed per width. */
const SHORT_GAP: Record<number, [number, number]> = {
	1280: [440, 460],
	1024: [435, 460],
	800: [400, 440],
}
