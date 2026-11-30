import { type Page } from '@playwright/test'
import { getWeekStart, serializeDate } from '#app/utils/date.ts'
import { prisma } from '#app/utils/db.server.ts'
import {
	browserToday,
	expect,
	hydrated,
	test,
} from '#tests/playwright-utils.ts'

/** Every font size of text inside the page's main area. */
async function sizesInMain(page: Page) {
	return page.evaluate(() => {
		const found = new Set<string>()
		const main = document.querySelector('#main-content')!
		const walker = document.createTreeWalker(main, NodeFilter.SHOW_TEXT)
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			const el = node.parentElement
			if (!el || !node.textContent?.trim()) continue
			const box = el.getBoundingClientRect()
			if (!box.width || !box.height) continue
			found.add(getComputedStyle(el).fontSize)
		}
		return [...found].sort()
	})
}

async function seed(user: { id: string; householdId: string }) {
	const base = { userId: user.id, householdId: user.householdId }
	const recipe = await prisma.recipe.create({
		data: {
			...base,
			title: 'Miso soup',
			totalTime: 20,
			ingredients: {
				create: { name: 'miso', amount: '2', unit: 'tbsp', order: 0 },
			},
			instructions: { create: { content: 'Warm the stock.', order: 0 } },
		},
	})
	const menu = await prisma.menu.create({
		data: {
			title: 'Friday supper',
			titleKey: 'friday supper',
			householdId: user.householdId,
			sections: {
				create: {
					name: null,
					order: 0,
					items: {
						create: {
							kind: 'recipe',
							order: 0,
							recipeId: recipe.id,
							recipeTitle: recipe.title,
						},
					},
				},
			},
		},
	})
	const today = browserToday()
	await prisma.mealPlan.create({
		data: {
			householdId: user.householdId,
			weekStart: getWeekStart(today),
			meals: {
				create: {
					date: today,
					order: 0,
					label: 'dinner',
					recipeItems: {
						create: {
							recipeId: recipe.id,
							recipeTitle: recipe.title,
							order: 0,
						},
					},
				},
			},
		},
	})
	await prisma.shoppingList.create({
		data: {
			...base,
			items: { create: { name: 'nori', quantity: '1', unit: 'pack' } },
		},
	})
	return { recipe, menu, weekStart: serializeDate(getWeekStart(today)) }
}

async function ready(page: Page, url: string, width: number) {
	await page.goto(url)
	await hydrated(page.locator('#main-content'))
	await page.evaluate(() => document.fonts.ready)
	// The page scrolls inside the body, whose scrollbar takes 15px of the
	// window: the content lays out at `width`.
	expect(
		await page.evaluate(
			() =>
				document.querySelector('#main-content')!.getBoundingClientRect().width,
		),
	).toBe(width)
}

for (const width of [1280, 768]) {
	test.describe(`at a ${width}px layout with a mouse`, () => {
		// The window is 15px wider than the layout, for the scrollbar.
		test.use({ viewport: { width: width + 15, height: 900 }, hasTouch: false })

		test(`reads in the same type sizes as a phone at a ${width}px layout`, async ({
			page,
			login,
		}) => {
			const user = await login()
			const { recipe, menu, weekStart } = await seed(user)

			await ready(page, `/recipes/${recipe.id}`, width)
			await expect(page.getByRole('heading', { level: 1 })).toHaveCSS(
				'font-size',
				'36px',
			)
			// The facts' values and Add to Plan are 16px, as on a phone; the
			// Metric chip is the shared controls' 14px.
			expect(await sizesInMain(page)).toEqual(
				['13.5px', '14px', '16px', '17px', '24px', '36px'].sort(),
			)

			await ready(page, `/recipes/menus/${menu.id}`, width)
			await expect(page.getByRole('heading', { level: 1 })).toHaveCSS(
				'font-size',
				'32px',
			)
			// A Recipe's letter is the one 14px text.
			expect(await sizesInMain(page)).toEqual(
				['14px', '16px', '17px', '32px'].sort(),
			)

			await ready(page, '/recipes/new', width)
			await expect(page.getByRole('heading', { level: 1 })).toHaveCSS(
				'font-size',
				'28px',
			)

			await ready(page, '/recipes', width)
			await expect(
				page.locator('#main-content h3', { hasText: 'Miso soup' }),
			).toHaveCSS('font-size', '17px')

			await ready(page, `/plan?weekStart=${weekStart}`, width)
			const agenda = page.getByTestId('desktop-plan')
			await expect(agenda.locator('h4', { hasText: 'Miso soup' })).toHaveCSS(
				'font-size',
				'17px',
			)
			// A Meal's label is the small label, as on a phone.
			await expect(
				agenda.locator('[data-meal-id] span', { hasText: 'Dinner' }).first(),
			).toHaveCSS('font-size', '13.5px')
			// The week's range is 20px serif and the day numbers 18px; the
			// scale chip is 14px.
			expect(await sizesInMain(page)).toEqual(
				['13.5px', '14px', '16px', '17px', '18px', '20px', '40px'].sort(),
			)

			await ready(page, '/shopping', width)
			await expect(
				page
					.locator('#main-content')
					.getByText('nori', { exact: true })
					.first(),
			).toHaveCSS('font-size', '17px')
			// The count beside the title is 16px and Later's heading 18px; a
			// row's Later and Delete, behind it until a swipe, are 12px as on a
			// phone.
			await expect(
				page.locator('#main-content').getByText('1 to buy', { exact: true }),
			).toHaveCSS('font-size', '16px')
			expect(await sizesInMain(page)).toEqual(
				['12px', '14px', '16px', '17px', '18px', '40px'].sort(),
			)

			await ready(page, '/settings/profile', width)
			const group = page.getByRole('heading', { level: 3, name: 'Account' })
			await expect(group).toHaveCSS('font-size', '13.5px')
			await expect(group).toHaveCSS('text-transform', 'none')
			await expect(group).toHaveCSS('letter-spacing', 'normal')
			// The big initial is the one size of its own.
			expect(await sizesInMain(page)).toEqual(
				['13.5px', '16px', '17px', '20px', '40px'].sort(),
			)
		})
	})
}
