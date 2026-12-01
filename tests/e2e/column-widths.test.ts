import { type Locator, type Page } from '@playwright/test'
import { prisma } from '#app/utils/db.server.ts'
import {
	expect,
	hydrated,
	openShopping,
	test,
} from '#tests/playwright-utils.ts'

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

type Screen =
	| 'plan'
	| 'recipe'
	| 'shopping'
	| 'recipe-edit'
	| 'settings'
	| 'menu'
	| 'import'
	| 'staples'
	| 'recipes'
	| 'menus'

/** The columns from 1080px up, where none of them is cut by the window. */
const FULL: Record<Screen, number> = {
	plan: 816,
	recipe: 816,
	shopping: 608,
	'recipe-edit': 608,
	settings: 608,
	menu: 608,
	import: 608,
	staples: 816,
	recipes: 1016,
	menus: 1016,
}

/** Today's columns at each width, in px. */
const COLUMNS: Record<number, Record<Screen, number>> = {
	1440: FULL,
	1280: FULL,
	// The wide column is the page less its padding here.
	1024: { ...FULL, recipes: 960, menus: 960 },
	// From 768px, below the 1024px breakpoint.
	800: {
		plan: 736,
		recipe: 736,
		shopping: 608,
		'recipe-edit': 608,
		settings: 608,
		menu: 608,
		import: 608,
		staples: 736,
		recipes: 736,
		menus: 736,
	},
	// The 481–767 band keeps a phone's columns: Shopping stays at 480 less
	// its padding, the other form screens at 672, Settings and the rest the
	// page's width.
	740: {
		plan: 676,
		recipe: 676,
		shopping: 416,
		'recipe-edit': 608,
		settings: 676,
		menu: 608,
		import: 608,
		staples: 676,
		recipes: 676,
		menus: 676,
	},
	390: {
		plan: 358,
		recipe: 358,
		shopping: 358,
		'recipe-edit': 358,
		settings: 358,
		menu: 358,
		import: 358,
		staples: 358,
		recipes: 358,
		menus: 358,
	},
}

test('each screen sits in its column: wide for Recipes and Menus, reading for Plan, a Recipe and Staples, form for the rest', async ({
	page,
	login,
}) => {
	test.setTimeout(120_000)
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
	const menu = await prisma.menu.create({
		data: {
			title: 'Friday supper',
			titleKey: 'friday supper',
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
		menu: `/recipes/menus/${menu.id}`,
		import: '/recipes/import',
		staples: '/staples',
		recipes: '/recipes',
		menus: '/recipes/menus',
	}

	// A blank page has no scrollbar gutter, so size the window on a real one.
	await page.goto(urls.plan)
	for (const width of [1440, 1280, 1024, 800, 740, 390]) {
		const expected = COLUMNS[width]
		await layoutWidth(page, width)
		const measured: Partial<Record<Screen, number | null>> = {}
		for (const screen of Object.keys(urls) as Screen[]) {
			await page.goto(urls[screen])
			// On a phone Menus' title follows "Recipes" in one row, which starts
			// on the column's edge.
			const title = page
				.locator(
					screen === 'menus'
						? '#main-content :is(h1, nav[aria-label="Library"]):visible'
						: '#main-content h1:visible',
				)
				.first()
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

test('a Shopping notice sits in the same column as the list', async ({
	page,
	login,
}) => {
	const user = await login()
	await prisma.subscription.create({ data: { userId: user.id, tier: 'pro' } })
	const list = await prisma.shoppingList.create({
		data: {
			userId: user.id,
			householdId: user.householdId,
			items: {
				create: [{ name: 'leeks' }, { name: 'rice' }, { name: 'tofu' }],
			},
		},
		include: { items: true },
	})
	for (const [width, name] of [
		[1280, 'leeks'],
		[800, 'rice'],
	] as const) {
		await openShopping(page)
		await layoutWidth(page, width)
		// Checking off an item someone else removed brings up the notice.
		const item = list.items.find((entry) => entry.name === name)!
		await prisma.shoppingListItem.delete({ where: { id: item.id } })
		await page
			.getByRole('group', { name: `${name} shopping item` })
			.getByRole('button', { name: /^Check off / })
			.click()
		const notice = page
			.locator('#main-content [role="alert"]')
			.filter({ hasText: 'This item was removed' })
		await expect(notice).toBeVisible()
		const title = page.locator('#main-content h1:visible').first()
		const titleEdges = await columnEdges(title)
		expect(await columnEdges(notice), `notice at ${width}`).toEqual(titleEdges)
		expect(titleEdges[1]! - titleEdges[0]!, `column at ${width}`).toBe(608)
	}
})
