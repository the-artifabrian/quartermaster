import fs from 'node:fs/promises'
import path from 'node:path'
import { type Page } from '@playwright/test'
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
	openShopping,
	test,
} from '#tests/playwright-utils.ts'
import { row, seed } from '#tests/shopping-rows.ts'

// A 2x1 PNG, enough for the image route to serve a photo.
const TINY_PNG = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEUlEQVR4nGP4z8DwH4QZYAwAR8oH+Y8FWnUAAAAASUVORK5CYII=',
	'base64',
)

type Owner = { id: string; householdId: string }

/**
 * A page printed from a phone-sized window, and an A4 page printed without
 * margins, where `md:` matches and `wide:` doesn't.
 */
const PAPER = [
	{ name: 'a narrow page', width: 718 },
	{ name: 'a 794px page', width: 794 },
] as const

async function print(page: Page, width: number, url: string) {
	await page.setViewportSize({ width, height: 1123 })
	await page.goto(url)
	await hydrated(page.locator('#main-content h1').first())
	await page.emulateMedia({ media: 'print' })
	await page.evaluate(() => document.fonts.ready.then(() => {}))
}

test.describe('a printed Recipe', () => {
	async function createRecipe(user: Owner) {
		const objectKey = `users/${user.id}/recipes/printed-pages/images/photo.png`
		const file = path.join('tests/fixtures/uploaded', objectKey)
		await fs.mkdir(path.dirname(file), { recursive: true })
		await fs.writeFile(file, TINY_PNG)
		return prisma.recipe.create({
			data: {
				title: 'Banana bread',
				userId: user.id,
				householdId: user.householdId,
				description: 'A loaf for the end of the week.',
				activeTime: 15,
				totalTime: 85,
				image: { create: { objectKey, altText: 'Banana bread on a plate' } },
				ingredients: {
					create: [
						{ name: 'ripe bananas', amount: '3', order: 0 },
						{ name: 'butter', amount: '75', unit: 'g', order: 1 },
					],
				},
				instructions: {
					create: [
						{ content: 'Mash the bananas.', order: 0 },
						{ content: 'Bake for an hour.', order: 1 },
					],
				},
			},
			select: { id: true },
		})
	}

	for (const paper of PAPER) {
		test(`on ${paper.name} keeps the print layout: facts in a line, no photo, two columns of ingredients, no step hairlines`, async ({
			page,
			login,
		}) => {
			const user = await login()
			const recipe = await createRecipe(user)
			await print(page, paper.width, `/recipes/${recipe.id}`)
			const at = await page.evaluate(() => {
				const header = document.querySelector('[data-recipe-header]')!
				const steps = [
					...document.querySelectorAll(
						'#main-content ol > li[role="checkbox"]',
					),
				]
				return {
					header: getComputedStyle(header).display,
					ingredientColumns: getComputedStyle(
						document.querySelector('#main-content ul.text-ingredient')!,
					).columnCount,
					stepLines: steps.map((li) => getComputedStyle(li).borderBottomWidth),
				}
			})
			// The screen's grid beside the photo stays off paper.
			expect(at.header).toBe('block')
			await expect(page.getByText('Total: 1 hr 25 min')).toBeVisible()
			await expect(page.locator('#main-content dl')).toBeHidden()
			await expect(
				page.getByRole('img', { name: 'Banana bread on a plate' }),
			).toBeHidden()
			expect(at.ingredientColumns).toBe('2')
			expect(at.stepLines).toEqual(['0px', '0px'])
		})
	}
})

test.describe('a printed Shopping list', () => {
	for (const paper of PAPER) {
		test(`on ${paper.name} lays out the rows and Checked as that width prints them`, async ({
			page,
			login,
		}) => {
			const user = await login()
			await seed(user, [
				{ name: 'Apples', quantity: '3' },
				{ name: 'Rice', quantity: '1', checked: true },
			])
			await openShopping(page)
			await print(page, paper.width, '/shopping')
			const wide = paper.width >= 768

			const apples = row(page, 'Apples')
			const name = (await apples
				.getByText('Apples', { exact: true })
				.boundingBox())!
			const amount = (await apples
				.getByText('3', { exact: true })
				.boundingBox())!
			const heading = page.locator('[data-shopping-checked-heading]')
			if (wide) {
				// The amount goes under the name, and the one list ends with
				// Clear checked rather than a Checked heading.
				expect(amount.y).toBeGreaterThanOrEqual(name.y + name.height - 1)
				expect(Math.round(amount.x)).toBe(Math.round(name.x))
				await expect(heading).toBeHidden()
				await expect(
					page.getByRole('button', { name: /^Clear checked/ }),
				).toBeVisible()
				// The add row's + keeps its place inside the column on paper.
				const ends = await page.evaluate(() => {
					const plus = document
						.querySelector('button[aria-label="Add to Next shop"] svg')!
						.getBoundingClientRect()
					const list = document.querySelector(
						'[data-testid="next-shopping-items"]',
					)!.parentElement!
					const style = getComputedStyle(list)
					return {
						plus: plus.right,
						column:
							list.getBoundingClientRect().right -
							parseFloat(style.paddingRight),
					}
				})
				expect(Math.round(ends.column - ends.plus)).toBe(6)
				// Printed from a touch screen, the row keeps its compact sizes:
				// the 44px ones are for a finger on a screen.
				const cdp = await page.context().newCDPSession(page)
				await cdp.send('Emulation.setTouchEmulationEnabled', {
					enabled: true,
					maxTouchPoints: 5,
				})
				expect(
					await page.evaluate(() => matchMedia('(pointer: coarse)').matches),
				).toBe(true)
				const height = async (name: string) =>
					Math.round(
						(await page.getByRole('button', { name }).boundingBox())!.height,
					)
				expect([
					Math.round(
						(await page.getByPlaceholder('Add an item…').boundingBox())!.height,
					),
					await height('+ Qty'),
					await height('Voice input'),
					await height('Add to Next shop'),
				]).toEqual([40, 20, 32, 32])
			} else {
				expect(amount.x).toBeGreaterThan(name.x + name.width)
				await expect(
					heading.getByRole('heading', { name: 'Checked', exact: true }),
				).toBeVisible()
			}
		})
	}
})

test.describe('a printed Plan', () => {
	/** The controls and links in the page that print, by name. */
	const shownControls = (page: Page) =>
		page.evaluate(() =>
			[
				...document.querySelectorAll(
					'#main-content :is(a[href], button, input, select, textarea, [role="button"], [tabindex]:not([tabindex="-1"]))',
				),
			]
				.filter(
					(el) =>
						el.getClientRects().length > 0 &&
						getComputedStyle(el).visibility === 'visible',
				)
				.map((el) => el.getAttribute('aria-label') ?? el.textContent?.trim())
				.sort(),
		)

	/**
	 * Next week, so the title row has "This week": a Dinner of two dishes,
	 * the second at 2×, a typed Meal, a Meal of one dish, and a Meal of two
	 * dishes with no label. This week has one dish today.
	 */
	async function seedWeek(user: Owner) {
		const recipe = (title: string) =>
			prisma.recipe.create({
				data: { title, userId: user.id, householdId: user.householdId },
			})
		const [miso, rice, stew] = [
			await recipe('Miso soup'),
			await recipe('Steamed rice'),
			await recipe('Lentil stew'),
		]
		const [pea, bread, tofu] = [
			await recipe('Pea soup'),
			await recipe('Flatbread'),
			await recipe('Tofu salad'),
		]
		const today = browserToday()
		await prisma.mealPlan.create({
			data: {
				householdId: user.householdId,
				weekStart: getWeekStart(today),
				meals: {
					create: {
						date: today,
						order: 0,
						recipeItems: {
							create: { recipeId: tofu.id, recipeTitle: tofu.title, order: 0 },
						},
					},
				},
			},
		})
		const weekStart = addDaysUTC(getWeekStart(browserToday()), 7)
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
							recipeItems: {
								create: [
									{ recipeId: miso.id, recipeTitle: miso.title, order: 0 },
									{
										recipeId: rice.id,
										recipeTitle: rice.title,
										order: 1,
										scaleMultiplier: 2,
										cooked: true,
									},
								],
							},
						},
						{
							date: addDaysUTC(weekStart, 1),
							order: 0,
							genericText: 'Leftovers',
						},
						{
							date: addDaysUTC(weekStart, 2),
							order: 0,
							recipeItems: {
								create: [
									{ recipeId: stew.id, recipeTitle: stew.title, order: 0 },
								],
							},
						},
						{
							date: addDaysUTC(weekStart, 3),
							order: 0,
							recipeItems: {
								create: [
									{ recipeId: pea.id, recipeTitle: pea.title, order: 0 },
									{ recipeId: bread.id, recipeTitle: bread.title, order: 1 },
								],
							},
						},
					],
				},
			},
		})
		return {
			url: `/plan?weekStart=${serializeDate(weekStart)}`,
			range: formatWeekRange(weekStart, serializeDate(browserToday())),
		}
	}

	test('on a 794px page prints the week without its buttons and fields', async ({
		page,
		login,
	}) => {
		const user = await login()
		const { url, range } = await seedWeek(user)
		await page.setViewportSize({ width: 794, height: 1123 })
		await page.goto(url)
		await hydrated(page.getByRole('link', { name: 'This week' }))
		await expect(
			page.getByRole('button', { name: /^Meal actions for/ }).first(),
		).toBeVisible()
		await page.emulateMedia({ media: 'print' })
		await page.evaluate(() => document.fonts.ready.then(() => {}))

		await expect(page.getByTestId('desktop-plan')).toBeVisible()
		await expect(page.getByTestId('mobile-plan')).toBeHidden()
		await expect(
			page.locator('#main-content p').filter({ hasText: range }),
		).toBeVisible()
		// What is left to see in the page: the Recipes' names, as links.
		expect(await shownControls(page)).toEqual([
			'Flatbread',
			'Lentil stew',
			'Miso soup',
			'Pea soup',
			'Steamed rice',
		])
		await expect(page.getByText('Leftovers')).toBeVisible()
		// A scale other than 1× prints as text.
		await expect(
			page.getByTestId('desktop-plan').getByText('2×', { exact: true }),
		).toBeVisible()
		// A Meal of two dishes with no label prints no line above them: on a
		// screen that line holds only the + and the dots.
		const lineAbovePea = page
			.locator('[data-meal-id]')
			.filter({ has: page.getByRole('link', { name: 'Pea soup' }) })
			.locator(':scope > div')
			.first()
		await expect(lineAbovePea).toBeHidden()
		// The cooked dish still strikes through, and every title keeps its
		// edge 32px in from the label line, where the circle was.
		const rice = page.getByRole('link', { name: 'Steamed rice' })
		await expect(rice.locator('xpath=ancestor::h4')).toHaveCSS(
			'text-decoration-line',
			'line-through',
		)
		const edges = await page.getByTestId('desktop-plan').evaluate((plan) => {
			const label = [...plan.querySelectorAll('span')].find(
				(s) => s.textContent === 'Dinner',
			)!
			return {
				label: label.getBoundingClientRect().left,
				titles: [...plan.querySelectorAll('h4')].map(
					(h) => h.getBoundingClientRect().left,
				),
			}
		})
		expect(edges.titles).toHaveLength(5)
		for (const left of edges.titles)
			expect(Math.round(left - edges.label)).toBe(32)
	})

	test('on a 794px page prints today’s row without its buttons and fields', async ({
		page,
		login,
	}) => {
		const user = await login()
		await seedWeek(user)
		await page.setViewportSize({ width: 794, height: 1123 })
		await page.goto('/plan')
		await hydrated(page.getByRole('button', { name: 'Mark Tofu salad cooked' }))
		const today = page.locator('#main-content section[data-tinted]')
		// A picker and a form left open in place don't print either.
		await today.getByRole('button', { name: /^Add Meal to / }).click()
		const composer = page.getByRole('region', { name: /^Add Meal for / })
		await expect(composer).toBeVisible()
		await today
			.getByRole('button', { name: 'Add Recipe to Tofu salad' })
			.click()
		const picker = today.locator('[data-meal-id] [data-no-day-swipe]')
		await expect(picker).toBeVisible()
		await page.emulateMedia({ media: 'print' })
		await page.evaluate(() => document.fonts.ready.then(() => {}))
		await expect(today).toBeVisible()
		await expect(today.getByText('Today', { exact: true })).toBeVisible()
		await expect(composer).toBeHidden()
		await expect(picker).toBeHidden()
		expect(await shownControls(page)).toEqual(['Tofu salad'])
	})

	test('on a narrow page prints the day as a phone shows it', async ({
		page,
		login,
	}) => {
		const user = await login()
		const { url } = await seedWeek(user)
		await print(page, 718, url)
		const day = page.getByTestId('mobile-plan')
		await expect(day).toBeVisible()
		await expect(page.getByTestId('desktop-plan')).toBeHidden()
		await expect(
			page.getByRole('link', { name: 'Previous week' }),
		).toBeVisible()
		await expect(page.getByRole('link', { name: 'Next week' })).toBeVisible()
		await expect(
			page.getByRole('button', { name: /^Add Meal to / }).first(),
		).toBeVisible()
		await expect(
			day.getByRole('button', { name: 'Add Meal', exact: true }),
		).toBeVisible()
		await expect(
			day.getByRole('button', { name: 'Mark Miso soup cooked' }),
		).toBeVisible()
		await expect(day.getByRole('link', { name: 'Miso soup' })).toBeVisible()
	})
})
