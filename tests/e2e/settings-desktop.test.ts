import { type Page } from '@playwright/test'
import { prisma } from '#app/utils/db.server.ts'
import { expect, hydrated, test } from '#tests/playwright-utils.ts'

/**
 * How far below the header each screen's title starts: Settings beside
 * Recipes, and Household beside a Recipe. On a touch screen the pushed
 * screens' bar is part of the header.
 */
async function titleTops(
	page: Page,
	user: { id: string; householdId: string },
	touch: boolean,
) {
	const recipe = await prisma.recipe.create({
		data: {
			title: 'Miso soup',
			userId: user.id,
			householdId: user.householdId,
		},
		select: { id: true },
	})
	const tops: Record<string, number> = {}
	for (const [name, url] of [
		['Recipes', '/recipes'],
		['Settings', '/settings/profile'],
		['a Recipe', `/recipes/${recipe.id}`],
		['Household', '/settings/profile/household'],
	] as const) {
		if (touch) {
			// Chromium's touch emulation drops the coarse pointer across navigations.
			const cdp = await page.context().newCDPSession(page)
			await cdp.send('Emulation.setTouchEmulationEnabled', {
				enabled: true,
				maxTouchPoints: 5,
			})
		}
		await page.goto(url)
		await hydrated(page.locator('#main-content h1').first())
		await page.evaluate(() => document.fonts.ready.then(() => {}))
		tops[name] = await page.evaluate(() => {
			const h1 = [...document.querySelectorAll('#main-content h1')].find(
				(h) => h.getClientRects().length > 0,
			)!
			const header = document.querySelector('[data-site-header]')!
			return Math.round(
				h1.getBoundingClientRect().top - header.getBoundingClientRect().bottom,
			)
		})
	}
	return tops
}

/** Settings' rows, group labels and the gaps between groups. */
async function settingsLayout(page: Page) {
	await page.evaluate(() => document.fonts.ready.then(() => {}))
	return page.evaluate(() => {
		const insets = [
			...document.querySelectorAll('#main-content .divide-y.rounded-lg'),
		]
		const rows = insets.flatMap((inset) => [
			...inset.querySelectorAll(
				':scope > a, :scope > div.flex, :scope > form > button',
			),
		])
		const labels = [...document.querySelectorAll('#main-content h3')].map(
			(h) => ({
				text: h.textContent,
				// Where the label's text starts, against its group's edge.
				left: (() => {
					const range = document.createRange()
					range.selectNodeContents(h)
					return Math.round(
						range.getBoundingClientRect().left -
							h.nextElementSibling!.getBoundingClientRect().left,
					)
				})(),
				gap: Math.round(
					h.nextElementSibling!.getBoundingClientRect().top -
						h.getBoundingClientRect().bottom,
				),
			}),
		)
		const groups = [
			...document.querySelector('#main-content h1 + div')!.children,
		]
		const gaps = groups
			.slice(1)
			.map((g, i) =>
				Math.round(
					g.getBoundingClientRect().top -
						groups[i]!.getBoundingClientRect().bottom,
				),
			)
		return {
			coarse: matchMedia('(pointer: coarse)').matches,
			rows: [
				...new Set(
					rows.map((r) => Math.round(r.getBoundingClientRect().height)),
				),
			],
			count: rows.length,
			labels,
			gaps: [...new Set(gaps)],
		}
	})
}

test.describe('Settings at a 1280px layout with a mouse', () => {
	test.use({ viewport: { width: 1295, height: 900 }, hasTouch: false })

	test('sets every row 56px, its group labels on the edge, 32px between groups', async ({
		page,
		login,
	}) => {
		await login()
		await page.goto('/settings/profile')
		await hydrated(page.getByRole('heading', { name: 'Settings', level: 1 }))
		const at = await settingsLayout(page)
		expect(at.count).toBeGreaterThanOrEqual(10)
		expect(at.rows).toEqual([56])
		expect(at.labels.map((l) => l.text)).toEqual(['General', 'Account', 'Data'])
		for (const label of at.labels) {
			expect(label.left).toBe(0)
			expect(label.gap).toBe(8)
		}
		expect(at.gaps).toEqual([32])
	})

	test('starts Settings’ title where Recipes starts its own, and Household’s where a Recipe’s starts', async ({
		page,
		login,
	}) => {
		const user = await login()
		const tops = await titleTops(page, user, false)
		expect(tops.Settings).toBe(tops.Recipes)
		expect(tops.Household).toBe(tops['a Recipe'])
		expect(tops.Household).toBe(24)
	})
})

test.describe('Settings at a 1024px layout with touch', () => {
	test.use({ viewport: { width: 1039, height: 900 }, hasTouch: true })

	// edit-title-row.test.ts checks every pushed screen's bar, Household's
	// among them, opened by its URL; this one gets there by a tap.
	test('keeps the same rows, and a tap opens Household with its Back on the column’s edge', async ({
		page,
		login,
	}) => {
		await login()
		await page.goto('/settings/profile')
		await hydrated(page.getByRole('heading', { name: 'Settings', level: 1 }))
		const at = await settingsLayout(page)
		expect(at.coarse).toBe(true)
		expect(at.rows).toEqual([56])
		await page.getByRole('link', { name: 'Household' }).tap()
		await expect(
			page.getByRole('link', { name: 'Back to Settings' }),
		).toBeVisible()
		const edges = await page.evaluate(() => {
			const icon = document
				.querySelector('[data-nav-back] svg')!
				.getBoundingClientRect()
			const column = document
				.querySelector('#main-content h1')!
				.getBoundingClientRect()
			return { icon: icon.left, column: column.left }
		})
		// The chevron's 24px box starts 8px into the gutter, so its stroke sits
		// about on the edge.
		expect(Math.round(edges.icon - edges.column)).toBe(-8)
	})

	test('starts the titles where Recipes and a Recipe start theirs', async ({
		page,
		login,
	}) => {
		const user = await login()
		const tops = await titleTops(page, user, true)
		expect(tops.Settings).toBe(tops.Recipes)
		expect(tops.Household).toBe(tops['a Recipe'])
	})
})

test.describe('Settings on a phone', () => {
	test.use({ viewport: { width: 405, height: 844 }, hasTouch: true })

	test('keeps its rows and labels as they were', async ({ page, login }) => {
		await login()
		await page.goto('/settings/profile')
		await hydrated(page.getByRole('heading', { name: 'Settings', level: 1 }))
		const at = await settingsLayout(page)
		expect(Math.min(...at.rows)).toBeLessThan(56)
		for (const label of at.labels) expect(label.left).toBe(4)
		expect(at.gaps).toEqual([24])
	})
})
