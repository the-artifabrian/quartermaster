import fs from 'node:fs/promises'
import path from 'node:path'
import { type Page } from '@playwright/test'
import { prisma } from '#app/utils/db.server.ts'
import { expect, hydrated, test } from '#tests/playwright-utils.ts'

// A 2x1 PNG, enough for the image route to serve a photo.
const TINY_PNG = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEUlEQVR4nGP4z8DwH4QZYAwAR8oH+Y8FWnUAAAAASUVORK5CYII=',
	'base64',
)

type Owner = { id: string; householdId: string }

async function createMenu(user: Owner) {
	const objectKey = `users/${user.id}/recipes/menu-desktop/images/photo.png`
	const file = path.join('tests/fixtures/uploaded', objectKey)
	await fs.mkdir(path.dirname(file), { recursive: true })
	await fs.writeFile(file, TINY_PNG)
	const tacos = await prisma.recipe.create({
		data: {
			title: 'Crispy fish tacos',
			userId: user.id,
			householdId: user.householdId,
			yieldAmount: 8,
			yieldLabel: 'tacos',
			image: { create: { objectKey } },
		},
		select: { id: true, title: true },
	})
	const salad = await prisma.recipe.create({
		data: {
			title: 'Green salad',
			userId: user.id,
			householdId: user.householdId,
		},
		select: { id: true, title: true },
	})
	const item = (r: { id: string; title: string }, order: number) => ({
		kind: 'recipe',
		recipeId: r.id,
		recipeTitle: r.title,
		scaleMultiplier: 1,
		order,
	})
	return prisma.menu.create({
		data: {
			title: 'Taco night',
			titleKey: 'taco night',
			householdId: user.householdId,
			sections: {
				create: {
					order: 0,
					items: {
						create: [
							{ ...item(tacos, 0), note: 'Warm the tortillas last.' },
							item(salad, 1),
							{
								kind: 'note',
								note: 'Beers in the fridge by six.',
								order: 2,
								shoppingLines: {
									create: [{ name: 'Lager', quantity: '6', order: 0 }],
								},
							},
						],
					},
				},
			},
		},
		select: { id: true },
	})
}

/** The rows of a Menu: where the parts sit and how they are drawn. */
async function rows(page: Page) {
	await page.evaluate(() => document.fonts.ready.then(() => {}))
	return page.evaluate(() => {
		const list = document.querySelector('#main-content section > ul')!
		const column = document.querySelector('#main-content h1')!
		const left = column.getBoundingClientRect().left
		const lis = [...list.children] as HTMLElement[]
		const recipe = (li: HTMLElement) => {
			const link = li.querySelector('a')!
			const ls = getComputedStyle(link)
			const name = link.querySelector('p')!
			const qty = link.querySelector('span.tabular-nums')
			const thumb = link.querySelector<HTMLElement>('[data-recipe-thumb]')!
			const letter = thumb.querySelector('span')
			const n = name.getBoundingClientRect()
			const q = qty?.getBoundingClientRect()
			const itemNote = [...link.querySelectorAll('p')].find(
				(p) => p.textContent === 'Warm the tortillas last.',
			)
			return {
				border: ls.borderTopWidth,
				bg: ls.backgroundColor,
				hairline:
					getComputedStyle(li).borderBottomStyle === 'solid'
						? getComputedStyle(li).borderBottomColor
						: null,
				height: Math.round(link.getBoundingClientRect().height),
				thumbLeft: Math.round(thumb.getBoundingClientRect().left - left),
				thumbSize: Math.round(thumb.getBoundingClientRect().width),
				thumbImage: getComputedStyle(thumb).backgroundImage.slice(0, 15),
				thumbBg: getComputedStyle(thumb).backgroundColor,
				letter: letter
					? {
							text: letter.textContent,
							opacity: getComputedStyle(letter).opacity,
						}
					: null,
				qtyUnderName: q
					? q.top >= n.bottom - 1 && Math.round(q.left) === Math.round(n.left)
					: null,
				// As on a phone, the quantity comes before the item's note.
				qtyAboveNote:
					q && itemNote
						? q.bottom <= itemNote.getBoundingClientRect().top + 1
						: null,
				name: link.textContent,
			}
		}
		const noteLi = lis[2]!
		const noteText = noteLi.querySelector('p')!
		return {
			muted: (() => {
				const probe = document.createElement('div')
				probe.className = 'bg-muted'
				document.body.append(probe)
				const c = getComputedStyle(probe).backgroundColor
				probe.remove()
				return c
			})(),
			photo: recipe(lis[0]!),
			plain: recipe(lis[1]!),
			note: {
				left: Math.round(noteLi.getBoundingClientRect().left - left),
				textLeft: Math.round(noteText.getBoundingClientRect().left - left),
				bg: getComputedStyle(noteLi).backgroundColor,
				border: getComputedStyle(noteLi).borderTopWidth,
			},
		}
	})
}

async function expectFlatRows(page: Page) {
	const at = await rows(page)
	for (const row of [at.photo, at.plain]) {
		expect(row.border).toBe('0px')
		expect(row.bg).toBe('rgba(0, 0, 0, 0)')
		expect(row.thumbLeft).toBe(0)
		expect(row.thumbSize).toBe(44)
	}
	expect(at.plain.height).toBe(60)
	// The quantity sits under the name, as on a phone.
	expect(at.photo.qtyUnderName).toBe(true)
	expect(at.photo.qtyAboveNote).toBe(true)
	// A hairline under the first row and between the second and the note.
	expect(at.photo.hairline).not.toBe('rgba(0, 0, 0, 0)')
	expect(at.photo.hairline).not.toBeNull()
	expect(at.plain.hairline).not.toBe('rgba(0, 0, 0, 0)')
	expect(at.plain.hairline).not.toBeNull()
	// A plain square in place of the letter tile, and the link reads only the
	// Recipe's name.
	expect(at.plain.thumbImage).toBe('none')
	expect(at.plain.thumbBg).toBe(at.muted)
	expect(at.plain.letter).toEqual({ text: 'G', opacity: '0' })
	await expect(
		page.locator('#main-content section > ul > li').nth(1).getByRole('link'),
	).toHaveAccessibleName('Green salad')
	// The note sits flat on the page on the content edge.
	expect(at.note.left).toBe(0)
	expect(at.note.textLeft).toBe(0)
	expect(at.note.bg).toBe('rgba(0, 0, 0, 0)')
	return at
}

test.describe('a Menu at a 1280px layout with a mouse', () => {
	test.use({ viewport: { width: 1295, height: 900 }, hasTouch: false })

	test('lists its Recipes as flat rows shaped as on a phone, on its page and shared', async ({
		page,
		login,
		browser,
	}) => {
		const user = await login()
		const menu = await createMenu(user)
		await page.goto(`/recipes/menus/${menu.id}`)
		await hydrated(page.getByRole('heading', { name: 'Taco night', level: 1 }))
		await expectFlatRows(page)
		await expect(page.getByRole('link', { name: /Green salad/ })).toBeVisible()

		const visitor = await (
			await browser.newContext({ viewport: { width: 1295, height: 900 } })
		).newPage()
		await visitor.goto(`/share/menus/${menu.id}`)
		await hydrated(
			visitor.getByRole('heading', { name: 'Taco night', level: 1 }),
		)
		await expectFlatRows(visitor)
		await visitor.context().close()
	})

	test('orders its actions as a Recipe does: Add to Plan, Edit, Share', async ({
		page,
		login,
	}) => {
		const user = await login()
		const menu = await createMenu(user)
		await page.goto(`/recipes/menus/${menu.id}`)
		await hydrated(page.getByRole('heading', { name: 'Taco night', level: 1 }))
		const main = page.locator('#main-content')
		const x = async (role: 'button' | 'link', name: string) =>
			(await main
				.getByRole(role, { name, exact: true })
				.filter({ visible: true })
				.boundingBox())!.x
		// Add to Plan, Edit, Share: a Recipe's order.
		const [plan, edit, share] = [
			await x('button', 'Add to Plan'),
			await x('link', 'Edit Menu'),
			await x('button', 'Share'),
		]
		expect(plan).toBeLessThan(edit)
		expect(edit).toBeLessThan(share)
	})

	test('its edit form and Recipe picker show a plain square for a Recipe without a photo', async ({
		page,
		login,
	}) => {
		const user = await login()
		const menu = await createMenu(user)
		await prisma.recipe.create({
			data: {
				title: 'Plain rice',
				userId: user.id,
				householdId: user.householdId,
			},
		})
		/** How a thumbnail is drawn: a gradient and letter, or a plain square. */
		const drawn = (thumb: ReturnType<Page['locator']>) =>
			thumb.evaluate((el) => {
				const probe = document.createElement('div')
				probe.className = 'bg-muted'
				document.body.append(probe)
				const muted = getComputedStyle(probe).backgroundColor
				probe.remove()
				const cs = getComputedStyle(el)
				return {
					image: cs.backgroundImage.slice(0, 15),
					plain: cs.backgroundColor === muted,
					letterOpacity: getComputedStyle(el.querySelector('span')!).opacity,
				}
			})
		const plainSquare = { image: 'none', plain: true, letterOpacity: '0' }

		await page.goto(`/recipes/menus/${menu.id}/edit`)
		await hydrated(page.locator('[data-nav-save]'))
		const salad = page
			.locator('#menu-form p', { hasText: /^Green salad$/ })
			.locator('xpath=ancestor::li[1]')
			.locator('[data-recipe-thumb]')
		expect(await drawn(salad)).toEqual(plainSquare)

		await page
			.getByRole('button', { name: 'Add Recipe', exact: true })
			.filter({ visible: true })
			.first()
			.click()
		await expect(page.getByLabel('Search Recipes')).toBeVisible()
		const rice = page
			.getByRole('button', { name: /Plain rice/ })
			.locator('[data-recipe-thumb]')
		expect(await drawn(rice)).toEqual(plainSquare)
	})

	test('keeps the cards on a printed page', async ({ page, login }) => {
		const user = await login()
		const menu = await createMenu(user)
		await page.setViewportSize({ width: 809, height: 1123 })
		await page.goto(`/recipes/menus/${menu.id}`)
		await hydrated(page.getByRole('heading', { name: 'Taco night', level: 1 }))
		await page.emulateMedia({ media: 'print' })
		const at = await rows(page)
		expect(at.photo.border).toBe('1px')
		expect(at.plain.thumbImage).toBe('linear-gradient')
		expect(at.plain.letter?.opacity).toBe('1')
		expect(at.photo.qtyUnderName).toBe(false)
		expect(at.note.border).toBe('1px')
	})
})

test.describe('a Menu at a 1024px layout with touch', () => {
	test.use({ viewport: { width: 1039, height: 900 }, hasTouch: true })

	test('lists the same flat rows', async ({ page, login }) => {
		const user = await login()
		const menu = await createMenu(user)
		await page.goto(`/recipes/menus/${menu.id}`)
		await hydrated(page.getByRole('heading', { name: 'Taco night', level: 1 }))
		expect(
			await page.evaluate(() => matchMedia('(pointer: coarse)').matches),
		).toBe(true)
		await expectFlatRows(page)
		await page.getByRole('link', { name: /Crispy fish tacos/ }).tap()
		await expect(
			page.getByRole('heading', { name: 'Crispy fish tacos', level: 1 }),
		).toBeVisible()
	})
})

test.describe('a Menu on a phone', () => {
	test.use({ viewport: { width: 405, height: 844 }, hasTouch: true })

	test('keeps the letter tile, read by the name beside it', async ({
		page,
		login,
	}) => {
		const user = await login()
		const menu = await createMenu(user)
		await page.goto(`/recipes/menus/${menu.id}`)
		await hydrated(page.getByRole('heading', { name: 'Taco night', level: 1 }))
		const at = await rows(page)
		expect(at.plain.thumbImage).toBe('linear-gradient')
		expect(at.plain.letter).toEqual({ text: 'G', opacity: '1' })
		expect(at.note.left).toBe(0)
		// The letter shows, but the name beside it is what is read.
		await expect(
			page.locator('#main-content section > ul > li').nth(1).getByRole('link'),
		).toHaveAccessibleName('Green salad')
	})
})
