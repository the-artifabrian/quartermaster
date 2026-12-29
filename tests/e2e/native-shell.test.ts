import { type Page } from '@playwright/test'
import { prisma } from '#app/utils/db.server.ts'
import {
	SAFARI_UA,
	SHELL_UA,
	setHomeIndicatorInset,
	setShellSafeArea,
} from '#tests/native-shell.ts'
import {
	expect,
	hintCookies,
	openShopping,
	test,
} from '#tests/playwright-utils.ts'

// The iOS app registers `haptic`, `theme`, `refresh` and `launch` message
// handlers on its web view. These stand-ins record what the page posts to them.
async function recordBridgeMessages(page: Page) {
	await page.addInitScript(() => {
		const messages: string[] = []
		const handler = (name: string) => ({
			postMessage: (message: string) => messages.push(`${name}:${message}`),
		})
		Object.assign(window, {
			__bridgeMessages: messages,
			webkit: {
				messageHandlers: {
					haptic: handler('haptic'),
					theme: handler('theme'),
					refresh: handler('refresh'),
					launch: handler('launch'),
				},
			},
		})
	})
	return () =>
		page.evaluate(
			() =>
				(window as unknown as { __bridgeMessages: string[] }).__bridgeMessages,
		)
}

async function createShoppingList(user: { id: string; householdId: string }) {
	const list = await prisma.shoppingList.create({
		data: {
			userId: user.id,
			householdId: user.householdId,
			items: { create: [{ name: 'Rice', quantity: '200', unit: 'g' }] },
		},
		include: { items: true },
	})
	return { list, rice: list.items[0]! }
}

/**
 * A sheet covers the tab bar: it rests on the bottom edge of the screen, and
 * what is in it stays clear of the home indicator (`inset`, px).
 */
async function expectSheetCoversTabBar(page: Page, inset: number) {
	await page.getByRole('button', { name: 'Add an item' }).click()

	const sheet = page.getByRole('dialog', { name: 'Add to Shopping' })
	const viewport = page.viewportSize()!
	// The sheet slides up as it opens; poll until it has settled.
	await expect
		.poll(async () => {
			const box = await sheet.boundingBox()
			return box ? Math.abs(box.y + box.height - viewport.height) : Infinity
		})
		.toBeLessThanOrEqual(1)
	const lowest = (await sheet
		.getByRole('button', { name: '+ Qty & unit' })
		.boundingBox())!
	expect(lowest.y + lowest.height).toBeLessThanOrEqual(viewport.height - inset)
}

// Guards the removed active-tab underline: the tab is its icon and label.
async function expectNoActiveTabUnderline(page: Page) {
	await expect(
		page
			.getByRole('navigation', { name: 'Main' })
			.getByRole('link', { name: 'Plan', exact: true })
			.locator(':scope > *'),
	).toHaveCount(2)
}

const count = (messages: string[], message: string) =>
	messages.filter((m) => m === message).length

const viewport = (page: Page) =>
	page.locator('meta[name="viewport"]').getAttribute('content')

test.describe('in the iOS app', () => {
	test.use({ userAgent: SHELL_UA, colorScheme: 'dark' })

	test('draws under the status bar, reports its first frame and the system theme', async ({
		page,
		navigate,
		login,
	}) => {
		const messages = await recordBridgeMessages(page)
		await login()
		await navigate('/recipes')

		expect(await viewport(page)).toContain('viewport-fit=cover')
		await expect(page.locator('[data-status-bar-backdrop]')).toHaveCount(1)
		// The shell lifts its cold-start picture on this; a page that never
		// posts it would stay covered until the shell gives up.
		await expect.poll(messages).toContain('launch:painted')
		await expect.poll(messages).toContain('theme:dark')
		expect(count(await messages(), 'launch:painted')).toBe(1)
	})

	test('checking a Shopping item taps the haptic and saves the check', async ({
		page,
		login,
	}) => {
		const messages = await recordBridgeMessages(page)
		const { rice } = await createShoppingList(await login())
		await openShopping(page)

		await page
			.getByRole('group', { name: 'Rice shopping item' })
			.getByRole('button', { name: /^Check off / })
			.click()

		const uncheck = page
			.getByRole('group', { name: 'Rice shopping item' })
			.getByRole('button', { name: /^Uncheck / })
		await expect(uncheck).toBeVisible()
		await expect
			.poll(
				async () =>
					(
						await prisma.shoppingListItem.findUniqueOrThrow({
							where: { id: rice.id },
						})
					).checked,
			)
			.toBe(true)
		// The check has settled; one tap gave one haptic.
		await expect(uncheck).not.toHaveAttribute('aria-busy', /.+/)
		expect(count(await messages(), 'haptic:selection')).toBe(1)
	})

	test('pull to refresh reloads the page data and then reports done', async ({
		page,
		login,
	}) => {
		const messages = await recordBridgeMessages(page)
		const { list } = await createShoppingList(await login())
		await openShopping(page)
		// Someone else adds an item; the open page does not know yet.
		await prisma.shoppingListItem.create({
			data: { listId: list.id, name: 'Lemons' },
		})

		const pull = () =>
			page.evaluate(() => window.dispatchEvent(new CustomEvent('qm:refresh')))
		const dones = async () => count(await messages(), 'refresh:done')

		await pull()
		await expect(
			page.getByRole('group', { name: 'Lemons shopping item' }),
		).toBeVisible()
		await expect.poll(dones).toBe(1)

		await pull()
		await expect.poll(dones).toBe(2)
	})

	test('a Recipe slides in from its card, and backing out of Edit does not slide it in again', async ({
		page,
		login,
	}) => {
		const messages = await recordBridgeMessages(page)
		// Counts the view transitions that move the page. The router also starts
		// one for a revalidation of a page a transition led to or from, which
		// moves nothing (`none`, nav-direction.ts) and is not counted.
		await page.addInitScript(() => {
			const start = document.startViewTransition.bind(document)
			Object.assign(window, { __viewTransitions: 0 })
			document.startViewTransition = (...args) => {
				const w = window as unknown as { __viewTransitions: number }
				const transition = start(...args)
				void transition.updateCallbackDone.then(() => {
					if (document.documentElement.dataset.navDirection !== 'none')
						w.__viewTransitions++
				})
				return transition
			}
		})
		const viewTransitions = () =>
			page.evaluate(
				() =>
					(window as unknown as { __viewTransitions: number })
						.__viewTransitions,
			)
		const user = await login()
		const recipe = await prisma.recipe.create({
			data: {
				title: 'Lemon rice',
				userId: user.id,
				householdId: user.householdId,
			},
		})
		const direction = () =>
			page.evaluate(() => document.documentElement.dataset.navDirection ?? null)

		await page.goto('/recipes')
		// The theme is posted after hydration, so the card link is live.
		await expect.poll(messages).toContain('theme:dark')
		await page.getByRole('link', { name: /Lemon rice/ }).click()
		await expect(page).toHaveURL(`/recipes/${recipe.id}`)
		// The URL changes before the router commits the new page.
		await expect.poll(direction).toBe('forward')
		await expect.poll(viewTransitions).toBe(1)

		await page.getByRole('link', { name: 'Edit Recipe' }).click()
		await expect(page).toHaveURL(`/recipes/${recipe.id}/edit`)
		await page.getByRole('link', { name: 'Cancel' }).click()
		await expect(
			page.getByRole('heading', { level: 1, name: 'Lemon rice' }),
		).toBeVisible()
		expect(await direction()).not.toBe('forward')

		// A tab switch from the Recipe starts no view transition: the page
		// swaps in one frame and the tab bar stays as it is.
		await page.setViewportSize({ width: 390, height: 844 })
		const transitionsBeforeTab = await viewTransitions()
		const tabBar = page.getByRole('navigation', { name: 'Main' })
		await tabBar.getByRole('link', { name: 'Plan', exact: true }).click()
		await expect(page).toHaveURL('/plan')
		await tabBar.getByRole('link', { name: 'Recipes', exact: true }).click()
		// The Recipes tab comes back to the Recipe it was on.
		await expect(page).toHaveURL(`/recipes/${recipe.id}`)
		expect(await viewTransitions()).toBe(transitionsBeforeTab)
	})
})

for (const theme of ['light', 'dark'] as const) {
	test.describe(`the homepage in the iOS app, ${theme}`, () => {
		test.use({ userAgent: SHELL_UA, colorScheme: theme })

		test(`reports the ${theme} theme, as every other page does`, async ({
			page,
			colorScheme,
			timezoneId,
		}) => {
			const messages = await recordBridgeMessages(page)
			// Off the hint check's reload (see hintCookies), which could post light
			// and then dark on a dark first visit.
			await page.context().addCookies(hintCookies({ colorScheme, timezoneId }))
			await page.goto('/')
			await expect.poll(messages).toContain(`theme:${theme}`)
			expect(await messages()).not.toContain(
				`theme:${theme === 'light' ? 'dark' : 'light'}`,
			)

			await page
				.getByRole('banner')
				.getByRole('link', { name: 'Log in' })
				.click()
			await expect(page).toHaveURL('/login')
			expect(await messages()).not.toContain(
				`theme:${theme === 'light' ? 'dark' : 'light'}`,
			)
		})
	})
}

test.describe('the tab bar in the iOS app', () => {
	test.use({ userAgent: SHELL_UA, viewport: { width: 390, height: 844 } })

	test('the tab bar floats as a 60px pill leaving 16pt inset plus 10px lift', async ({
		page,
		login,
	}) => {
		await setHomeIndicatorInset(page, 34)
		await login()
		await page.goto('/plan')
		// The 60px pill, 10px lift, and 16pt of the 34pt home indicator inset.
		const bar = (await page.locator('[data-bottom-nav]').boundingBox())!
		expect(bar.height).toBe(86)
		const pill = (await page.locator('[data-bottom-nav-pill]').boundingBox())!
		expect(pill.height).toBe(60)
		expect(pill.width).toBeLessThan(390)
		// Pill bottom sits 26px above the screen bottom, clear of the 13pt indicator.
		expect(Math.round(844 - (pill.y + pill.height))).toBe(26)
		await expectNoActiveTabUnderline(page)
	})

	test('the insets the shell sets before the first paint lay out the header and the tab bar', async ({
		page,
		login,
	}) => {
		// Playwright's env() insets are 0, so the shell's values stand alone.
		await setShellSafeArea(page, { top: 59, bottom: 34 })
		await login()
		await page.goto('/plan')
		expect(
			(await page.locator('[data-status-bar-backdrop]').boundingBox())?.height,
		).toBe(59)
		// A tab's page has no brand row: the header is the status bar's
		// height, and the title starts under it.
		expect((await page.getByRole('banner').boundingBox())?.height).toBe(59)
		expect(
			(await page.getByRole('heading', { level: 1 }).boundingBox())!.y,
		).toBeGreaterThanOrEqual(59)
		expect(
			(await page.locator('[data-bottom-nav]').boundingBox())?.height,
		).toBe(86)
		// A pushed page: the 44pt floating glass nav bar and the status bar
		// above it (no bottom hairline on phones).
		await page.goto('/settings/profile/household')
		expect((await page.getByRole('banner').boundingBox())?.height).toBe(103)
	})

	test("the larger of env() and the shell's inset wins, so a stale shell value cannot shrink the layout", async ({
		page,
		login,
	}) => {
		await setHomeIndicatorInset(page, 34)
		await setShellSafeArea(page, { top: 0, bottom: 0 })
		await login()
		await page.goto('/plan')
		expect(
			(await page.locator('[data-bottom-nav]').boundingBox())?.height,
		).toBe(86)
	})

	test('with no home indicator inset, the tab bar is its 60px pill plus 10px lift', async ({
		page,
		login,
	}) => {
		await createShoppingList(await login())
		await openShopping(page)
		// The 60px pill and 10px lift; the inset stops at 0.
		expect(
			(await page.locator('[data-bottom-nav]').boundingBox())?.height,
		).toBe(70)
		await expectSheetCoversTabBar(page, 0)
	})

	test('the brand row is as tall as a native nav bar, and Settings is a tab', async ({
		page,
		login,
	}) => {
		await login()
		// A signed-in page of no tab keeps the brand row.
		await page.goto('/support')
		// Playwright has no status bar, so the header is the 44pt row and its
		// 1px bottom border.
		expect((await page.getByRole('banner').boundingBox())?.height).toBe(45)
		await expect(
			page.getByRole('banner').getByRole('link', { name: 'Settings' }),
		).toBeHidden()
		await expect(
			page.locator('[data-bottom-nav]').getByRole('link', { name: 'Settings' }),
		).toBeVisible()
	})

	test('signed out, the header keeps its padding around Sign up', async ({
		page,
	}) => {
		await page.goto('/login')
		await expect(
			page.getByRole('banner').getByRole('link', { name: 'Sign up' }),
		).toBeVisible()
		expect((await page.getByRole('banner').boundingBox())?.height).toBe(69)
	})

	test('a sheet covers the tab bar and keeps clear of the home indicator', async ({
		page,
		login,
	}) => {
		await setHomeIndicatorInset(page, 34)
		await createShoppingList(await login())
		await openShopping(page)
		await expectSheetCoversTabBar(page, 34)
	})

	test('a tab tap or Enter taps the haptic once', async ({ page, login }) => {
		const messages = await recordBridgeMessages(page)
		await login()
		await openShopping(page)
		const tabHaptics = async () => count(await messages(), 'haptic:selection')

		const tabBar = page.getByRole('navigation', { name: 'Main' })
		const plan = tabBar.getByRole('link', { name: 'Plan', exact: true })
		await plan.click()
		await expect(page).toHaveURL('/plan')
		// The press and the click after it have both run once the switch ends.
		await expect(plan).not.toHaveAttribute('data-pending', /.+/)
		expect(await tabHaptics()).toBe(1)

		const shop = tabBar.getByRole('link', { name: 'Shopping', exact: true })
		await shop.focus()
		await page.keyboard.press('Enter')
		await expect(page).toHaveURL('/shopping')
		await expect(shop).not.toHaveAttribute('data-pending', /.+/)
		expect(await tabHaptics()).toBe(2)
	})
})

test.describe('in a browser', () => {
	test.use({ userAgent: SAFARI_UA })

	test('the header and the tab bar keep their heights', async ({
		page,
		login,
	}) => {
		await page.setViewportSize({ width: 390, height: 844 })
		await setHomeIndicatorInset(page, 34)
		await login()
		// The brand row on a page of no tab (the logo and 12px above and below
		// it, and its border); a tab's page has none.
		await page.goto('/support')
		expect((await page.getByRole('banner').boundingBox())?.height).toBe(53)
		await page.goto('/plan')
		expect((await page.getByRole('banner').boundingBox())?.height).toBe(0)
		// The 60px floating pill, 10px lift, and the whole 34pt inset.
		expect(
			(await page.locator('[data-bottom-nav]').boundingBox())?.height,
		).toBe(104)
		await expectNoActiveTabUnderline(page)
	})

	test('keeps the layout clear of the status bar', async ({
		page,
		navigate,
		login,
	}) => {
		await login()
		await navigate('/recipes')

		expect(await viewport(page)).not.toContain('viewport-fit')
		await expect(page.locator('[data-status-bar-backdrop]')).toHaveCount(0)
	})
})

test.describe('in the iOS app on a phone', () => {
	test.use({
		viewport: { width: 390, height: 844 },
		hasTouch: true,
		userAgent: SHELL_UA,
	})

	test('pushed pages float glass capsules over a transparent strip while tab roots stay opaque', async ({
		page,
		login,
	}) => {
		const opaque = (background: string) =>
			// Every colour syntax writes transparency as a fourth value: rgba(…, a)
			// or "/ a" in the newer ones. An opaque colour has none, or 1.
			(/\/\s*([\d.]+%?)\s*\)$/.exec(background)?.[1] ??
				/^rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\)$/.exec(background)?.[1] ??
				'1') === '1'
		const colors = () =>
			page.evaluate(() => {
				const bg = (selector: string) => {
					const el = document.querySelector(selector)
					return el ? getComputedStyle(el).backgroundColor : ''
				}
				const back = document.querySelector('[data-nav-back]')
				return {
					header: bg('[data-site-header]'),
					strip: bg('[data-status-bar-backdrop]'),
					page: bg('body'),
					backBlur: back ? getComputedStyle(back).backdropFilter : '',
				}
			})
		await login()
		// A pushed page: transparent header & status bar strip with glass Back capsule.
		await page.goto('/settings/profile/household')
		const pushed = await colors()
		expect(opaque(pushed.header)).toBe(false)
		expect(pushed.strip).toBe(pushed.header)
		expect(pushed.backBlur).toContain('blur(')

		// A tab's page has no brand row: the strip is the page's opaque color.
		await page.goto('/plan')
		const tab = await colors()
		expect(opaque(tab.strip)).toBe(true)
		expect(tab.strip).toBe(tab.page)
	})
})
