import { type Page } from '@playwright/test'
import { prisma } from '#app/utils/db.server.ts'
import { expect, hydrated, test } from '#tests/playwright-utils.ts'

type Owner = { id: string; householdId: string }

async function createLongRecipe(user: Owner) {
	return prisma.recipe.create({
		data: {
			title: 'Slow-roasted tomato soup',
			userId: user.id,
			householdId: user.householdId,
			ingredients: {
				create: Array.from({ length: 14 }, (_, order) => ({
					order,
					name: `ingredient ${order + 1}`,
					amount: '1',
				})),
			},
			instructions: {
				create: Array.from({ length: 8 }, (_, order) => ({
					order,
					content: `Step ${order + 1}: stir, taste and give it another ten minutes.`,
				})),
			},
		},
		select: { id: true },
	})
}

async function createMenu(user: Owner) {
	return prisma.menu.create({
		data: {
			title: 'Friday supper',
			titleKey: 'friday supper',
			householdId: user.householdId,
			sections: { create: { order: 0 } },
		},
		select: { id: true },
	})
}

const R = (n: number) => Math.round(n * 10) / 10

/** What the pointer lands on at the centre of the page's h1. */
function underH1Centre(page: Page) {
	return page.evaluate(() => {
		const h1 = document.querySelector('#main-content h1')!
		const r = h1.getBoundingClientRect()
		const hit = document.elementFromPoint(
			(r.left + r.right) / 2,
			(r.top + r.bottom) / 2,
		)
		return hit === h1 || h1.contains(hit)
			? 'h1'
			: hit?.closest('[data-nav-bar]')
				? 'bar'
				: (hit?.tagName ?? null)
	})
}

/** Where the edit screen's parts sit, in window pixels. */
async function layout(page: Page) {
	await page.evaluate(() => document.fonts.ready.then(() => {}))
	return page.evaluate(() => {
		const box = (el: Element) => {
			const r = el.getBoundingClientRect()
			return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }
		}
		const bar = document.querySelector('[data-nav-bar]')!
		const header = document.querySelector('[data-site-header]')!
		const h1 = document.querySelector('#main-content h1')!
		const column = h1.parentElement!
		const cs = getComputedStyle(column)
		const pinned = document.querySelector('[data-nav-pinned-title]')
		const barStyle = getComputedStyle(bar)
		return {
			coarse: matchMedia('(pointer: coarse)').matches,
			bar: box(bar),
			barShown: barStyle.display !== 'none',
			barBg: barStyle.backgroundColor,
			barShadow: barStyle.boxShadow,
			barInner: {
				left:
					bar.getBoundingClientRect().left + parseFloat(barStyle.paddingLeft),
				right:
					bar.getBoundingClientRect().right - parseFloat(barStyle.paddingRight),
			},
			header: box(header),
			h1: box(h1),
			// Where the title's words end; the h1 itself spans the column.
			h1TextRight: (() => {
				const range = document.createRange()
				range.selectNodeContents(h1)
				return range.getBoundingClientRect().right
			})(),
			column: {
				left: column.getBoundingClientRect().left + parseFloat(cs.paddingLeft),
				right:
					column.getBoundingClientRect().right - parseFloat(cs.paddingRight),
			},
			cancel: box(document.querySelector('[data-nav-back]')!),
			save: box(document.querySelector('[data-nav-save]')!),
			pinned:
				pinned && getComputedStyle(pinned).display !== 'none'
					? {
							...box(pinned),
							opacity: getComputedStyle(pinned).opacity,
							text: getComputedStyle(pinned, '::before').content,
						}
					: null,
			navBarBottom: parseFloat(
				getComputedStyle(document.documentElement).getPropertyValue(
					'--nav-bar-bottom',
				),
			),
		}
	})
}

test.describe('an edit screen at a 1280px layout with a mouse', () => {
	test.use({ viewport: { width: 1295, height: 900 }, hasTouch: false })

	test('puts Cancel and Save at the end of the title row, on the column edge, on every edit screen', async ({
		page,
		login,
	}) => {
		const user = await login()
		const recipe = await createLongRecipe(user)
		const menu = await createMenu(user)
		for (const [url, heading] of [
			[`/recipes/${recipe.id}/edit`, 'Edit Recipe'],
			['/recipes/new', 'New Recipe'],
			['/recipes/menus/new', 'New Menu'],
			[`/recipes/menus/${menu.id}/edit`, 'Edit Menu'],
		] as const) {
			await page.goto(url)
			await hydrated(page.getByRole('heading', { name: heading, level: 1 }))
			const at = await layout(page)
			// The bar takes no room of its own: the title starts 24px under the header.
			expect(R(at.h1.top - at.header.bottom)).toBe(24)
			// Cancel then Save, both on the title's row, Save ending on the column's edge.
			expect(R(at.save.right)).toBe(R(at.column.right))
			expect(at.cancel.right).toBeLessThan(at.save.left)
			expect(at.cancel.left).toBeGreaterThan(at.h1TextRight + 16)
			const mid = (b: { top: number; bottom: number }) => (b.top + b.bottom) / 2
			expect(Math.abs(mid(at.save) - mid(at.h1))).toBeLessThan(1)
			expect(Math.abs(mid(at.cancel) - mid(at.h1))).toBeLessThan(1)
			expect(R(at.save.bottom - at.save.top)).toBe(36)
			// The row is clear at the top: no fill, no hairline, its title hidden,
			// and the pointer reaches the page's h1 under it.
			expect(at.barBg).toBe('rgba(0, 0, 0, 0)')
			expect(at.barShadow).toBe('none')
			expect(at.pinned?.opacity).toBe('0')
			expect(await underH1Centre(page)).toBe('h1')
			// Cancel and Save still take the pointer there.
			expect(
				await page.evaluate(() =>
					['[data-nav-back]', '[data-nav-save]'].map((selector) => {
						const el = document.querySelector(selector)!
						const r = el.getBoundingClientRect()
						const hit = document.elementFromPoint(
							(r.left + r.right) / 2,
							(r.top + r.bottom) / 2,
						)
						return hit === el || el.contains(hit)
					}),
				),
			).toEqual([true, true])
			// Its title is drawn exactly where the page's h1 is.
			expect(at.pinned).not.toBeNull()
			expect(R(at.pinned!.left)).toBe(R(at.h1.left))
			expect(R(at.pinned!.top)).toBe(R(at.h1.top))
			expect(R(at.pinned!.bottom)).toBe(R(at.h1.bottom))
			// The row's foot is what scroll margins and toasts clear.
			expect(R(at.navBarBottom)).toBe(Math.round(at.bar.bottom))
		}
	})

	test('draws Cancel and Save as the shared buttons, and keeps Cancel still while saving', async ({
		page,
		login,
	}) => {
		const user = await login()
		const recipe = await createLongRecipe(user)
		await page.goto(`/recipes/${recipe.id}/edit`)
		const title = page.getByLabel('Title')
		await hydrated(title)
		const save = page.locator('[data-nav-save]')
		const cancel = page.locator('[data-nav-back]')
		const looks = () =>
			page.evaluate(() => {
				const style = (el: Element) => {
					const cs = getComputedStyle(el)
					return {
						weight: cs.fontWeight,
						size: cs.fontSize,
						pointer: cs.pointerEvents,
						ring: cs.boxShadow,
					}
				}
				return {
					save: style(document.querySelector('[data-nav-save]')!),
					cancel: style(document.querySelector('[data-nav-back]')!),
				}
			})
		const rest = await looks()
		expect(rest.save.weight).toBe('500')
		expect(rest.cancel.weight).toBe('500')
		expect(rest.save.size).toBe('16px')
		// The keyboard's ring, as the shared Button draws it.
		await cancel.focus()
		await page.keyboard.press('Tab')
		await expect(save).toBeFocused()
		expect((await looks()).save.ring).not.toBe('none')

		const cancelAtRest = await cancel.boundingBox()
		let release!: () => void
		const held = new Promise<void>((resolve) => (release = resolve))
		await page.route(`**/recipes/${recipe.id}/edit*`, async (route) => {
			if (route.request().method() === 'POST') await held
			await route.continue()
		})
		await title.fill('Slow-roasted tomato soup, again')
		await save.click()
		await expect(save).toHaveText('Saving')
		expect(await cancel.boundingBox()).toEqual(cancelAtRest)
		expect((await looks()).save.pointer).toBe('none')
		release()
		await expect(page).toHaveURL(`/recipes/${recipe.id}`)
	})

	test('keeps the row pinned under the header as the form scrolls', async ({
		page,
		login,
	}) => {
		const user = await login()
		const recipe = await createLongRecipe(user)
		await page.goto(`/recipes/${recipe.id}/edit`)
		await hydrated(page.getByRole('heading', { name: 'Edit Recipe', level: 1 }))
		const rest = await layout(page)
		expect(await underH1Centre(page)).toBe('h1')
		await page.evaluate(() => window.scrollTo(0, 900))
		await expect(page.locator('[data-nav-bar]')).toHaveAttribute(
			'data-stuck',
			'',
		)
		const stuck = await layout(page)
		expect(stuck.h1.bottom).toBeLessThan(stuck.header.bottom)
		expect(stuck.save).toEqual(rest.save)
		expect(stuck.pinned?.opacity).toBe('1')
		expect(stuck.pinned?.text).toBe('"Edit Recipe"')
		expect(stuck.pinned!.top).toBe(rest.pinned!.top)
		expect(stuck.barBg).not.toBe('rgba(0, 0, 0, 0)')
		expect(stuck.barShadow).not.toBe('none')
		// Once opaque the row takes the pointer, as the header does.
		const hit = await page.evaluate(
			({ x, y }) =>
				Boolean(document.elementFromPoint(x, y)?.closest('[data-nav-bar]')),
			{
				x: (rest.h1.left + rest.h1.right) / 2,
				y: (rest.h1.top + rest.h1.bottom) / 2,
			},
		)
		expect(hit).toBe(true)
		await page.evaluate(() => window.scrollTo(0, 0))
		await expect(page.locator('[data-nav-bar]')).not.toHaveAttribute(
			'data-stuck',
		)
	})

	test('scrolls the field a Save finds wrong to below the row', async ({
		page,
		login,
	}) => {
		const user = await login()
		const recipe = await createLongRecipe(user)
		await page.goto(`/recipes/${recipe.id}/edit`)
		const title = page.getByLabel('Title')
		await hydrated(title)
		await title.fill('')
		await page.evaluate(() =>
			window.scrollTo(0, document.documentElement.scrollHeight),
		)
		await page.locator('[data-nav-save]').click()
		await expect(title).toBeFocused()
		const top = await title.evaluate((el) => el.getBoundingClientRect().top)
		const at = await layout(page)
		expect(top).toBeGreaterThanOrEqual(at.bar.bottom)
	})

	test('sends the form once from Save or Return in the title, and asks before Cancel drops changes', async ({
		page,
		login,
	}) => {
		const user = await login()
		const recipe = await createLongRecipe(user)
		const url = `/recipes/${recipe.id}/edit`
		const posts: string[] = []
		page.on('request', (request) => {
			if (request.method() === 'POST' && request.url().includes(url))
				posts.push(request.url())
		})
		await page.goto(url)
		const title = page.getByLabel('Title')
		await hydrated(title)
		// One Save in the page, and it is the form's default button.
		expect(
			await page.evaluate(() => {
				const form =
					document.querySelector<HTMLFormElement>('#main-content form')!
				return [...document.querySelectorAll('button')]
					.filter((b) => b.form === form && b.type === 'submit')
					.map((b) => b.textContent)
			}),
		).toEqual(['Save'])
		// Cancel, then Save, come before the page's fields, by the same names.
		const cancel = page.getByRole('link', { name: 'Cancel', exact: true })
		await cancel.focus()
		await page.keyboard.press('Tab')
		await expect(
			page.getByRole('button', { name: 'Save', exact: true }),
		).toBeFocused()
		await page.keyboard.press('Tab')
		await expect(page.locator('#main-content :focus')).toHaveCount(1)

		await title.fill('Slow-roasted tomato soup, again')
		await cancel.click()
		await expect(
			page.getByRole('dialog', { name: 'Discard changes?' }),
		).toBeVisible()
		await page.getByRole('button', { name: 'Keep Editing' }).click()
		await expect(
			page.getByRole('dialog', { name: 'Discard changes?' }),
		).toBeHidden()

		await title.press('Enter')
		await expect(page).toHaveURL(`/recipes/${recipe.id}`)
		await expect(
			page.getByRole('heading', {
				name: 'Slow-roasted tomato soup, again',
				level: 1,
			}),
		).toBeVisible()
		expect(posts).toHaveLength(1)
		await expect
			.poll(() =>
				prisma.recipe.findUnique({
					where: { id: recipe.id },
					select: { title: true },
				}),
			)
			.toEqual({ title: 'Slow-roasted tomato soup, again' })

		await page.goto(url)
		await hydrated(title)
		await title.fill('Slow-roasted tomato soup, third time')
		await page.locator('[data-nav-save]').click()
		await expect(page).toHaveURL(`/recipes/${recipe.id}`)
		expect(posts).toHaveLength(2)
	})

	test('keeps the bar off paper', async ({ page, login }) => {
		const user = await login()
		const recipe = await createLongRecipe(user)
		await page.setViewportSize({ width: 809, height: 1123 })
		await page.goto(`/recipes/${recipe.id}/edit`)
		await hydrated(page.getByRole('heading', { name: 'Edit Recipe', level: 1 }))
		await page.emulateMedia({ media: 'print' })
		await expect(page.locator('[data-nav-bar]')).toBeHidden()
		await expect(page.locator('[data-nav-save]')).toBeHidden()
	})
})

test.describe('an edit screen at a 768px layout with a mouse', () => {
	test.use({ viewport: { width: 783, height: 900 }, hasTouch: false })

	test('keeps Save on the column’s edge and Cancel clear of the title', async ({
		page,
		login,
	}) => {
		const user = await login()
		const recipe = await createLongRecipe(user)
		await page.goto(`/recipes/${recipe.id}/edit`)
		await hydrated(page.getByRole('heading', { name: 'Edit Recipe', level: 1 }))
		const at = await layout(page)
		expect(at.coarse).toBe(false)
		expect(R(at.save.right)).toBe(R(at.column.right))
		expect(at.cancel.left).toBeGreaterThan(at.h1TextRight + 16)
		expect(R(at.h1.top - at.header.bottom)).toBe(24)
	})
})

test.describe('the nav bar at a 1024px layout with touch', () => {
	test.use({ viewport: { width: 1039, height: 900 }, hasTouch: true })

	async function touchOn(page: Page) {
		// Chromium's touch emulation drops the coarse pointer across navigations.
		const cdp = await page.context().newCDPSession(page)
		await cdp.send('Emulation.setTouchEmulationEnabled', {
			enabled: true,
			maxTouchPoints: 5,
		})
	}

	test('keeps Cancel and Save in the bar, its ends on the form column', async ({
		page,
		login,
	}) => {
		const user = await login()
		const recipe = await createLongRecipe(user)
		await touchOn(page)
		await page.goto(`/recipes/${recipe.id}/edit`)
		await hydrated(page.getByRole('heading', { name: 'Edit Recipe', level: 1 }))
		const at = await layout(page)
		expect(at.coarse).toBe(true)
		expect(at.barShown).toBe(true)
		// The bar is the header's second row, as on a phone.
		expect(R(at.header.bottom - at.bar.bottom)).toBe(1)
		expect(R(at.bar.bottom - at.bar.top)).toBe(44)
		expect(at.h1.top).toBeGreaterThan(at.bar.bottom)
		expect(at.pinned).toBeNull()
		expect(R(at.barInner.left)).toBe(R(at.column.left))
		expect(R(at.barInner.right)).toBe(R(at.column.right))
		// The words keep their places at the ends: Cancel's text on the left
		// edge, Save's on the right.
		expect(R(at.cancel.left + 8)).toBe(R(at.column.left))
		expect(R(at.save.right - 8)).toBe(R(at.column.right))
		await page.locator('[data-nav-save]').tap()
		await expect(page).toHaveURL(`/recipes/${recipe.id}`)
	})

	test('lines every pushed screen’s bar up with its own column, Back’s chevron or Cancel’s word on the edge', async ({
		page,
		login,
	}) => {
		test.setTimeout(60_000)
		const user = await login()
		const recipe = await createLongRecipe(user)
		const menu = await createMenu(user)
		// The screen, what its bar starts with, and its column's width.
		const screens = [
			['a Recipe', `/recipes/${recipe.id}`, 'chevron', 880],
			['Recipe edit', `/recipes/${recipe.id}/edit`, 'Cancel', 672],
			['New Recipe', '/recipes/new', 'Cancel', 672],
			['Import', '/recipes/import', 'chevron', 672],
			['a Menu', `/recipes/menus/${menu.id}`, 'chevron', 672],
			['Menu edit', `/recipes/menus/${menu.id}/edit`, 'Cancel', 672],
			['New Menu', '/recipes/menus/new', 'Cancel', 672],
			['Household', '/settings/profile/household', 'chevron', 672],
			['Upgrade', '/upgrade', 'chevron', 768],
		] as const
		const measured: Record<string, unknown> = {}
		const expected: Record<string, unknown> = {}
		for (const [name, url, start, width] of screens) {
			await touchOn(page)
			await page.goto(url)
			const back = page.locator('[data-nav-back]')
			await hydrated(back)
			await page.evaluate(() => document.fonts.ready.then(() => {}))
			const at = await page.evaluate(() => {
				const bar = document.querySelector('[data-nav-bar]')!
				const bs = getComputedStyle(bar)
				const column = document
					.querySelector('#main-content h1')!
					.closest(
						'.container, .container-narrow, .container-form, .container-content, .container-grid',
					)!
				const cs = getComputedStyle(column)
				const c = column.getBoundingClientRect()
				const b = bar.getBoundingClientRect()
				const backLink = document.querySelector('[data-nav-back]')!
				const chevron = backLink.querySelector('svg')
				const colLeft = c.left + parseFloat(cs.paddingLeft)
				return {
					coarse: matchMedia('(pointer: coarse)').matches,
					barLeft: Math.round(b.left + parseFloat(bs.paddingLeft) - colLeft),
					barRight: Math.round(
						b.right -
							parseFloat(bs.paddingRight) -
							(c.right - parseFloat(cs.paddingRight)),
					),
					// The chevron's 24px box starts 8px into the gutter, so its
					// stroke sits about on the edge; Cancel's word starts on it.
					start: chevron
						? Math.round(chevron.getBoundingClientRect().left - colLeft)
						: (() => {
								const range = document.createRange()
								range.selectNodeContents(backLink)
								return Math.round(range.getBoundingClientRect().left - colLeft)
							})(),
					width: Math.round(c.width),
				}
			})
			measured[name] = at
			expected[name] = {
				coarse: true,
				barLeft: 0,
				barRight: 0,
				start: start === 'chevron' ? -8 : 0,
				width,
			}
		}
		expect(measured).toEqual(expected)
	})
})
