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

async function ready(page: Page, url: string) {
	await page.goto(url)
	await hydrated(page.locator('#main-content'))
	await page.evaluate(() => document.fonts.ready)
}

for (const width of [1280, 768]) {
	test.describe(`at ${width}px with a mouse`, () => {
		// The test browser's scrollbar takes 15px of the window.
		test.use({ viewport: { width: width + 15, height: 900 }, hasTouch: false })

		test(`reads in the same type sizes as a phone at ${width}px`, async ({
			page,
			login,
		}) => {
			const user = await login()
			const { recipe, menu, weekStart } = await seed(user)

			await ready(page, `/recipes/${recipe.id}`)
			await expect(page.getByRole('heading', { level: 1 })).toHaveCSS(
				'font-size',
				'36px',
			)

			await ready(page, `/recipes/menus/${menu.id}`)
			await expect(page.getByRole('heading', { level: 1 })).toHaveCSS(
				'font-size',
				'32px',
			)

			await ready(page, '/recipes/new')
			await expect(page.getByRole('heading', { level: 1 })).toHaveCSS(
				'font-size',
				'28px',
			)

			await ready(page, '/recipes')
			await expect(
				page.locator('#main-content h3', { hasText: 'Miso soup' }),
			).toHaveCSS('font-size', '17px')

			await ready(page, `/plan?weekStart=${weekStart}`)
			const agenda = page.getByTestId('desktop-plan')
			await expect(agenda.locator('h4', { hasText: 'Miso soup' })).toHaveCSS(
				'font-size',
				'17px',
			)
			const addRecipe = agenda.getByRole('button', {
				name: 'Add Recipe to Miso soup',
			})
			await expect(addRecipe).toHaveCSS('font-size', '13.5px')

			await ready(page, '/shopping')
			await expect(
				page
					.locator('#main-content')
					.getByText('nori', { exact: true })
					.first(),
			).toHaveCSS('font-size', '17px')

			await ready(page, '/settings/profile')
			const group = page.getByRole('heading', { level: 3, name: 'Account' })
			await expect(group).toHaveCSS('font-size', '13.5px')
			await expect(group).toHaveCSS('text-transform', 'none')
			await expect(group).toHaveCSS('letter-spacing', 'normal')
			await expect(group).toHaveText('Account')
			// The big initial is the one size of its own.
			expect(await sizesInMain(page)).toEqual(
				['13.5px', '16px', '17px', '20px', '40px'].sort(),
			)
		})
	})
}
