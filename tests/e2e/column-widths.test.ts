import { type Locator, type Page } from '@playwright/test'
import { prisma } from '#app/utils/db.server.ts'
import { expect, hydrated, test } from '#tests/playwright-utils.ts'

/** The page columns' classes (see `app/styles/tailwind.css`). */
const COLUMN_WRAPPERS =
	'.container, .container-narrow, .container-form, .container-content, .container-grid'

/** Sizes the window so the page itself is `width` wide, past any scrollbar. */
async function layoutWidth(page: Page, width: number) {
	await page.setViewportSize({ width, height: 900 })
	const page_ = await page.evaluate(
		() => document.documentElement.getBoundingClientRect().width,
	)
	if (page_ !== width) {
		await page.setViewportSize({ width: width + (width - page_), height: 900 })
	}
	expect(
		await page.evaluate(
			() => document.documentElement.getBoundingClientRect().width,
		),
	).toBe(width)
}

/**
 * A screen's column: from the left edge of its title to the right edge of
 * the content box it sits in (its rows end there; a row's tap area may reach
 * past it into the gutter). Returns null when the title is off the column's
 * left edge, so a title that drifts fails too.
 */
async function column(title: Locator) {
	return title.evaluate((el, COLUMN_WRAPPERS) => {
		const wrapper = el.closest(COLUMN_WRAPPERS)!
		const box = wrapper.getBoundingClientRect()
		const style = getComputedStyle(wrapper)
		const left = box.left + parseFloat(style.paddingLeft)
		const right = box.right - parseFloat(style.paddingRight)
		const titleLeft = el.getBoundingClientRect().left
		return Math.abs(titleLeft - left) < 0.5
			? Math.round(right - titleLeft)
			: null
	}, COLUMN_WRAPPERS)
}

/** The content box of the column that holds `el`, as [left, right]. */
async function columnEdges(el: Locator) {
	return el.evaluate((node, COLUMN_WRAPPERS) => {
		const wrapper = node.closest(COLUMN_WRAPPERS)!
		const box = wrapper.getBoundingClientRect()
		const style = getComputedStyle(wrapper)
		return [
			Math.round(box.left + parseFloat(style.paddingLeft)),
			Math.round(box.right - parseFloat(style.paddingRight)),
		]
	}, COLUMN_WRAPPERS)
}

type Screen = 'plan' | 'recipe' | 'shopping' | 'recipe-edit' | 'settings'

/** Today's columns at each width, in px. */
const COLUMNS: Record<number, Record<Screen, number>> = {
	1280: {
		plan: 1016,
		recipe: 816,
		shopping: 608,
		'recipe-edit': 608,
		settings: 608,
	},
	1024: {
		plan: 960,
		recipe: 816,
		shopping: 608,
		'recipe-edit': 608,
		settings: 608,
	},
	// The 481–767 band keeps a phone's columns: Shopping stays at 480 less
	// its padding, Settings the page's width.
	740: {
		plan: 676,
		recipe: 676,
		shopping: 416,
		'recipe-edit': 608,
		settings: 676,
	},
	390: {
		plan: 358,
		recipe: 358,
		shopping: 358,
		'recipe-edit': 358,
		settings: 358,
	},
}

test('each screen sits in its column: wide for Plan, reading for a Recipe, form for Shopping, the edit screens and Settings', async ({
	page,
	login,
}) => {
	test.setTimeout(60_000)
	const user = await login()
	const recipe = await prisma.recipe.create({
		data: {
			userId: user.id,
			householdId: user.householdId,
			title: 'Miso soup',
			ingredients: {
				create: { name: 'miso', amount: '2', unit: 'tbsp', order: 0 },
			},
			// From 768px the Recipe's column shrinks to a short Recipe's content,
			// so these steps are long enough to fill it.
			instructions: {
				create: [
					'Warm the stock in a wide pan over a low heat until it steams, without letting it boil, and keep it there while you get the rest ready.',
					'Whisk the miso with a ladle of the warm stock until smooth, then stir it back into the pan with the tofu and spring onions and serve at once.',
				].map((content, order) => ({ content, order })),
			},
		},
	})
	await prisma.shoppingList.create({
		data: {
			userId: user.id,
			householdId: user.householdId,
			items: { create: [{ name: 'leeks' }, { name: 'tofu' }] },
		},
	})
	const urls: Record<Screen, string> = {
		plan: '/plan',
		recipe: `/recipes/${recipe.id}`,
		shopping: '/shopping',
		'recipe-edit': `/recipes/${recipe.id}/edit`,
		settings: '/settings/profile',
	}

	// A blank page has no scrollbar gutter, so size the window on a real one.
	await page.goto(urls.plan)
	for (const width of [1280, 1024, 740, 390]) {
		const expected = COLUMNS[width]
		await layoutWidth(page, width)
		const measured: Partial<Record<Screen, number | null>> = {}
		for (const screen of Object.keys(urls) as Screen[]) {
			await page.goto(urls[screen])
			const title = page.locator('#main-content h1:visible').first()
			await hydrated(title)
			await page.evaluate(() => document.fonts.ready)
			measured[screen] = await column(title)

			if (screen === 'shopping') {
				// The title row and the list move together.
				const list = page.getByRole('group', { name: 'leeks shopping item' })
				const [left, right] = await columnEdges(list)
				const [titleLeft, titleRight] = await columnEdges(title)
				expect([left, right], `Shopping's list at ${width}`).toEqual([
					titleLeft,
					titleRight,
				])
			}
		}
		expect(measured, `columns at ${width}`).toEqual(expected)
	}
})
