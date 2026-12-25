import fs from 'node:fs/promises'
import path from 'node:path'
import { type Page } from '@playwright/test'
import { prisma } from '#app/utils/db.server.ts'
import {
	animationsFinished,
	expect,
	hydrated,
	test,
} from '#tests/playwright-utils.ts'

// A 2x1 PNG, enough for the image route to serve a photo.
const TINY_PNG = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEUlEQVR4nGP4z8DwH4QZYAwAR8oH+Y8FWnUAAAAASUVORK5CYII=',
	'base64',
)

const LONG_DESCRIPTION =
	'A thick soup for a cold weekend. The tomatoes roast slowly until they are sweet and jammy, the beans go in for the last half hour, and the sage and garlic toast goes on top just before it comes to the table, still crackling from the grill. It keeps for three days and freezes well without the toast, so make plenty.'

type Owner = { id: string; householdId: string }

async function createRecipe(
	user: Owner,
	title: string,
	{ photo = true, description = LONG_DESCRIPTION as string | null } = {},
) {
	let image
	if (photo) {
		const objectKey = `users/${user.id}/recipes/${title.replace(/\W+/g, '-')}/images/photo.png`
		const file = path.join('tests/fixtures/uploaded', objectKey)
		await fs.mkdir(path.dirname(file), { recursive: true })
		await fs.writeFile(file, TINY_PNG)
		image = { create: { objectKey, altText: `${title} on a plate` } }
	}
	return prisma.recipe.create({
		data: {
			title,
			userId: user.id,
			householdId: user.householdId,
			description,
			activeTime: 15,
			totalTime: 85,
			yieldAmount: 1,
			yieldLabel: 'loaf',
			image,
			ingredients: {
				create: [
					{ name: 'ripe bananas', amount: '3', order: 0 },
					{
						name: 'butter',
						amount: '75',
						unit: 'g',
						notes: 'melted',
						order: 1,
					},
					{ name: 'egg', amount: '1', order: 2 },
					{ name: 'plain flour', amount: '190', unit: 'g', order: 3 },
				],
			},
			instructions: { create: [{ content: 'Bake for an hour.', order: 0 }] },
		},
		select: { id: true, title: true },
	})
}

/** Where the title block's parts sit, in page pixels. */
async function topBlock(page: Page) {
	await page.evaluate(() => document.fonts.ready)
	const column = await page.evaluate(
		() =>
			document.querySelector('.container-content')!.getBoundingClientRect()
				.width,
	)
	const block = await page
		.locator('[data-recipe-header]')
		.evaluate((header) => {
			const box = (el: Element | null | undefined) => {
				if (!el) return null
				const r = el.getBoundingClientRect()
				if (!r.width || !r.height) return null
				return { top: r.top, bottom: r.bottom, left: r.left, right: r.right }
			}
			const title = box(header.querySelector('h1'))!
			const photo = box(header.querySelector('img'))
			const description = box(header.querySelector(':scope > p'))
			const facts = box(header.querySelector('dl'))
			const plan = [...header.querySelectorAll('button')].find(
				(b) => b.textContent?.trim() === 'Add to Plan' && box(b),
			)
			const actions = box(plan?.parentElement)
			const text = [title, description, facts, actions].filter(
				(b) => b !== null,
			)
			return {
				title,
				photo,
				description,
				facts,
				actions,
				actionLines: plan
					? new Set(
							[...plan.parentElement!.querySelectorAll('button, a')].map((b) =>
								Math.round(b.getBoundingClientRect().top),
							),
						).size
					: 0,
				textBottom: Math.max(...text.map((b) => b.bottom)),
			}
		})
	return { ...block, column }
}

/** The photo's tallest: as tall as it is wide. */
function photoCap(photo: { left: number; right: number }) {
	return photo.right - photo.left
}

/** The tops and heights of the one-line ingredient rows. */
async function ingredientRows(page: Page) {
	const rows = page.locator('#ingredients-list').getByRole('checkbox')
	await expect(rows.first()).toBeVisible()
	return rows.evaluateAll((items) =>
		items.map((item) => {
			const r = item.getBoundingClientRect()
			return { top: Math.round(r.top), height: Math.round(r.height) }
		}),
	)
}

function pitches(rows: Array<{ top: number }>) {
	return [...new Set(rows.slice(1).map((row, i) => row.top - rows[i]!.top))]
}

async function expectPhotoBesideText(page: Page) {
	const block = await topBlock(page)
	const photo = block.photo!
	// The description and facts sit in the text column, beside the photo.
	expect(block.description!.right).toBeLessThanOrEqual(photo.left)
	expect(block.description!.top).toBeLessThan(photo.bottom)
	expect(block.facts!.right).toBeLessThanOrEqual(photo.left)
	// The photo is cut to the text's height, so no empty space is left under
	// the text, up to the photo's tallest.
	if (block.textBottom - block.title.top <= photoCap(photo)) {
		expect(Math.abs(photo.bottom - block.textBottom)).toBeLessThanOrEqual(2)
	} else {
		expect(photo.bottom - photo.top).toBeCloseTo(photoCap(photo), 0)
	}
	expect(Math.abs(photo.top - block.title.top)).toBeLessThanOrEqual(1)
	return block
}

test.describe('a Recipe at a 1280px layout with a mouse', () => {
	test.use({ viewport: { width: 1295, height: 900 }, hasTouch: false })

	test('sets the description, facts and a named Add to Plan beside a photo cut to their height', async ({
		page,
		login,
	}) => {
		const user = await login()
		const recipe = await createRecipe(user, 'Banana bread')

		await page.goto(`/recipes/${recipe.id}`)
		const plan = page.getByRole('button', { name: 'Add to Plan' })
		await hydrated(plan)
		await expect(plan).toHaveText('Add to Plan')
		const block = await expectPhotoBesideText(page)
		const photoHeight = block.photo!.bottom - block.photo!.top
		expect(photoHeight).toBeGreaterThanOrEqual(200)
		expect(photoHeight).toBeLessThanOrEqual(photoCap(block.photo!) + 0.5)
		expect(block.actionLines).toBe(1)

		// Add to Plan comes first, on screen and to the keyboard.
		await page.getByRole('heading', { level: 1 }).click()
		const order: Array<string | null> = []
		for (let i = 0; i < 7; i++) {
			await page.keyboard.press('Tab')
			order.push(
				await page.evaluate(
					() =>
						document.activeElement?.getAttribute('aria-label') ??
						document.activeElement?.textContent?.trim() ??
						null,
				),
			)
		}
		expect(order).toEqual([
			'Add to Plan',
			'Add to favorites',
			'Add to To try',
			'Edit Recipe',
			'Copy Recipe',
			'Share',
			'More actions',
		])

		// One-line rows are 48px apart, each 48px tall.
		const rows = await ingredientRows(page)
		expect(pitches(rows)).toEqual([48])
		expect([...new Set(rows.map((row) => row.height))]).toEqual([48])

		// It opens under itself and plans the Recipe.
		await page.keyboard.press('Shift+Tab')
		await page.keyboard.press('Shift+Tab')
		await page.keyboard.press('Shift+Tab')
		await page.keyboard.press('Shift+Tab')
		await page.keyboard.press('Shift+Tab')
		await page.keyboard.press('Shift+Tab')
		await expect(plan).toBeFocused()
		const trigger = (await plan.boundingBox())!
		await page.keyboard.press('Enter')
		const picker = page.getByRole('dialog')
		await expect(picker).toBeVisible()
		await animationsFinished(page)
		const opened = (await picker.boundingBox())!
		expect(opened.y).toBeGreaterThanOrEqual(trigger.y + trigger.height)
		expect(Math.abs(opened.x - trigger.x)).toBeLessThanOrEqual(1)
		await picker.getByRole('button', { name: 'Add to Plan' }).click()
		await expect(page.getByText(/^Added to Today/)).toBeVisible()
		await expect
			.poll(() =>
				prisma.mealRecipeItem.count({
					where: {
						recipeId: recipe.id,
						meal: { mealPlan: { householdId: user.householdId } },
					},
				}),
			)
			.toBe(1)
	})

	test('keeps the photo at least 200px tall and no taller than it is wide', async ({
		page,
		login,
	}) => {
		const user = await login()
		const short = await createRecipe(user, 'Toast', { description: null })
		const long = await createRecipe(user, 'Slow-roasted tomato soup', {
			description: LONG_DESCRIPTION.repeat(2),
		})

		await page.goto(`/recipes/${short.id}`)
		await hydrated(page.getByRole('button', { name: 'Add to Plan' }))
		let block = await topBlock(page)
		// Less text than 200px: the photo stops at 200, under the text's foot.
		expect(block.textBottom - block.title.top).toBeLessThan(200)
		expect(block.photo!.bottom - block.photo!.top).toBe(200)

		await page.goto(`/recipes/${long.id}`)
		await hydrated(page.getByRole('button', { name: 'Add to Plan' }))
		block = await topBlock(page)
		// More text than the photo is wide: the photo stops square.
		expect(block.photo!.right - block.photo!.left).toBe(360)
		expect(block.textBottom - block.title.top).toBeGreaterThan(360)
		expect(block.photo!.bottom - block.photo!.top).toBe(360)
	})

	test('keeps a wrapped ingredient row and a section heading clear of their neighbours', async ({
		page,
		login,
	}) => {
		const user = await login()
		const recipe = await prisma.recipe.create({
			data: {
				title: 'Tomato soup',
				userId: user.id,
				householdId: user.householdId,
				ingredients: {
					create: [
						{ name: 'For the soup', isHeading: true, order: 0 },
						{ name: 'olive oil', amount: '2', unit: 'tbsp', order: 1 },
						{
							name: 'garlic',
							amount: '1',
							unit: 'head',
							notes:
								'cloves separated and left unpeeled, then roasted whole with the tomatoes',
							order: 2,
						},
						{ name: 'onions', amount: '2', order: 3 },
						{ name: 'stock', amount: '1', unit: 'l', order: 4 },
						{ name: 'For the toast', isHeading: true, order: 5 },
						{ name: 'sourdough', amount: '6', unit: 'slices', order: 6 },
					],
				},
			},
		})

		await page.goto(`/recipes/${recipe.id}`)
		await hydrated(page.getByRole('button', { name: 'Add to Plan' }))
		await page.evaluate(() => document.fonts.ready)
		// Each row's or heading's lines of text, top and bottom.
		const items = await page
			.locator('#ingredients-list li')
			.evaluateAll((lis) =>
				lis.map((li) => {
					const text =
						li.querySelector('[data-ingredient-text]') ??
						li.querySelector('[data-ingredient-heading]')!
					const range = document.createRange()
					range.selectNodeContents(text)
					const lines = new Map<number, { top: number; bottom: number }>()
					for (const r of range.getClientRects()) {
						if (!r.width) continue
						const key = Math.round(r.top + r.height / 2)
						const line = [...lines.entries()].find(
							([middle]) => Math.abs(middle - key) < 6,
						)
						if (line) {
							line[1].top = Math.min(line[1].top, r.top)
							line[1].bottom = Math.max(line[1].bottom, r.bottom)
						} else lines.set(key, { top: r.top, bottom: r.bottom })
					}
					return [...lines.values()].sort((a, b) => a.top - b.top)
				}),
			)
		const [soup, oil, garlic, onions, stock, toast, sourdough] = items as [
			Array<{ top: number; bottom: number }>,
			...Array<Array<{ top: number; bottom: number }>>,
		]
		expect(soup).toHaveLength(1)
		expect(garlic!.length).toBeGreaterThan(1)
		const gap = (
			above: Array<{ bottom: number }>,
			below: Array<{ top: number }>,
		) => below[0]!.top - above[above.length - 1]!.bottom

		// A wrapped row sits as far from the next row as one-line rows sit from
		// each other, and further than its own lines sit apart.
		const insideRow = garlic![1]!.top - garlic![0]!.bottom
		const afterWrapped = gap(garlic!, onions!)
		const betweenOneLine = gap(onions!, stock!)
		expect(afterWrapped).toBeGreaterThan(insideRow)
		expect(afterWrapped).toBeGreaterThanOrEqual(betweenOneLine - 2)
		expect(gap(oil!, garlic!)).toBeGreaterThanOrEqual(betweenOneLine - 2)

		// A heading has more room above it than below it.
		expect(gap(stock!, toast!)).toBeGreaterThan(gap(toast!, sourdough!))
		expect(sourdough).toHaveLength(1)
	})

	test('draws the hairlines between steps in the full border color, as a phone does', async ({
		page,
		login,
	}) => {
		const user = await login()
		const recipe = await prisma.recipe.create({
			data: {
				title: 'Miso soup',
				userId: user.id,
				householdId: user.householdId,
				instructions: {
					create: ['Warm the stock.', 'Whisk in the miso.', 'Serve.'].map(
						(content, order) => ({ content, order }),
					),
				},
			},
			select: { id: true },
		})
		const lines = () =>
			page.evaluate(() => {
				const probe = document.createElement('div')
				probe.className = 'border-border border'
				document.body.append(probe)
				const token = getComputedStyle(probe).borderTopColor
				probe.remove()
				const steps = [
					...document.querySelectorAll(
						'#main-content ol > li[role="checkbox"]',
					),
				]
				return {
					token,
					// Each step but the last has a line under it.
					lines: steps.slice(0, -1).map((li) => {
						const cs = getComputedStyle(li)
						return `${cs.borderBottomWidth} ${cs.borderBottomColor}`
					}),
				}
			})
		await page.goto(`/recipes/${recipe.id}`)
		await hydrated(page.getByRole('heading', { name: 'Miso soup', level: 1 }))
		const wide = await lines()
		expect(wide.lines).toEqual([`1px ${wide.token}`, `1px ${wide.token}`])
		await page.setViewportSize({ width: 405, height: 844 })
		await expect.poll(async () => (await lines()).lines).toEqual(wide.lines)
	})

	test('at 768px keeps the actions on one line and fills the column without a photo', async ({
		page,
		login,
	}) => {
		await page.setViewportSize({ width: 783, height: 900 })
		const user = await login()
		const photo = await createRecipe(
			user,
			'Slow-roasted tomato and white bean soup with crispy sage and garlic toast',
			{ description: LONG_DESCRIPTION },
		)
		const plain = await createRecipe(user, 'Soup', {
			photo: false,
			description: null,
		})

		await page.goto(`/recipes/${photo.id}`)
		await hydrated(page.getByRole('button', { name: 'Add to Plan' }))
		let block = await expectPhotoBesideText(page)
		expect(block.actionLines).toBe(1)
		expect(block.actions!.right).toBeLessThanOrEqual(block.photo!.left)

		await page.goto(`/recipes/${plain.id}`)
		await hydrated(page.getByRole('button', { name: 'Add to Plan' }))
		block = await topBlock(page)
		expect(block.photo).toBeNull()
		expect(block.column).toBe(768)
	})

	test('sets a shared Recipe the same way, with no actions', async ({
		page,
		login,
	}) => {
		const user = await login()
		const recipe = await createRecipe(user, 'Banana bread')

		await page.goto(`/share/${recipe.id}`)
		await hydrated(page.getByRole('heading', { level: 1 }))
		await expect(page.getByRole('button', { name: 'Add to Plan' })).toHaveCount(
			0,
		)
		const block = await expectPhotoBesideText(page)
		const photoHeight = block.photo!.bottom - block.photo!.top
		expect(photoHeight).toBeGreaterThanOrEqual(200)
		expect(photoHeight).toBeLessThanOrEqual(photoCap(block.photo!) + 0.5)
		// The facts are labels over values, the yield among them.
		await expect(page.getByText('Makes', { exact: true })).toBeVisible()
		await expect(page.getByText('1 loaf', { exact: true })).toBeVisible()
		// So the line under Ingredients is left to screen readers until scaled.
		expect(
			await page
				.getByText('Makes 1 loaf', { exact: true })
				.evaluate((line) => line.parentElement!.getBoundingClientRect().width),
		).toBeLessThanOrEqual(1)
		expect(pitches(await ingredientRows(page))).toEqual([48])
	})
})

test.describe('a Recipe at a 1024px layout with a finger', () => {
	test.use({ viewport: { width: 1039, height: 900 }, hasTouch: true })

	/** Chromium can drop a touch screen's coarse pointer across a navigation. */
	async function openTouched(page: Page, url: string) {
		const cdp = await page.context().newCDPSession(page)
		await cdp.send('Emulation.setTouchEmulationEnabled', {
			enabled: true,
			maxTouchPoints: 5,
		})
		await page.goto(url)
		expect(
			await page.evaluate(() => matchMedia('(pointer: coarse)').matches),
		).toBe(true)
	}

	test('keeps 44px targets, 48px rows and the photo beside the text', async ({
		page,
		login,
	}) => {
		const user = await login()
		const recipe = await createRecipe(user, 'Banana bread')

		await openTouched(page, `/recipes/${recipe.id}`)
		const plan = page.getByRole('button', { name: 'Add to Plan' })
		await hydrated(plan)
		const block = await expectPhotoBesideText(page)
		const photoHeight = block.photo!.bottom - block.photo!.top
		expect(photoHeight).toBeGreaterThanOrEqual(200)
		expect(photoHeight).toBeLessThanOrEqual(photoCap(block.photo!) + 0.5)
		expect(block.actionLines).toBe(1)

		for (const name of [
			'Add to Plan',
			'Add to favorites',
			'Copy Recipe',
			'Share',
			'More actions',
		]) {
			expect(
				(await page.getByRole('button', { name }).boundingBox())!.height,
			).toBe(44)
		}
		const rows = await ingredientRows(page)
		expect(pitches(rows)).toEqual([48])
		const cart = page.getByRole('button', { name: 'Add to Shopping' }).first()
		expect(await cart.boundingBox()).toMatchObject({ width: 44, height: 44 })

		await plan.tap()
		const picker = page.getByRole('dialog')
		await expect(picker).toBeVisible()
		await picker.getByRole('button', { name: 'Add to Plan' }).tap()
		await expect(page.getByText(/^Added to Today/)).toBeVisible()
		await expect
			.poll(() =>
				prisma.mealRecipeItem.count({
					where: {
						recipeId: recipe.id,
						meal: { mealPlan: { householdId: user.householdId } },
					},
				}),
			)
			.toBe(1)

		await openTouched(page, `/share/${recipe.id}`)
		await hydrated(page.getByRole('heading', { level: 1 }))
		await expectPhotoBesideText(page)
	})
})
