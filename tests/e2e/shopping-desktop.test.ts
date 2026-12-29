import { type Locator, type Page } from '@playwright/test'
import { getWeekStart } from '#app/utils/date.ts'
import { prisma } from '#app/utils/db.server.ts'
import {
	animationsFinished,
	expect,
	openShopping,
	test,
} from '#tests/playwright-utils.ts'
import {
	advanceUntil,
	isCheckWrite,
	namesIn,
	pauseClock,
	row,
	savedChecks,
	seed,
	wrapperIn,
} from '#tests/shopping-rows.ts'

const SCREENS = [
	{ name: '1280 with a mouse', width: 1280, height: 800, touch: false },
	{ name: '1024 with touch', width: 1024, height: 768, touch: true },
] as const

/** A finger taps; a mouse clicks. */
const press = (target: Locator, touch: boolean) =>
	touch ? target.tap() : target.click()

/** The visible title, without the words only a screen reader hears. */
const titleText = (page: Page) =>
	page.getByRole('heading', { level: 1 }).evaluate((h1) => {
		let text = ''
		const walk = (node: Node) => {
			if (node.nodeType === Node.TEXT_NODE) text += node.textContent
			else if (
				node instanceof HTMLElement &&
				!node.classList.contains('sr-only') &&
				getComputedStyle(node).display !== 'none'
			)
				node.childNodes.forEach(walk)
		}
		walk(h1)
		return text.replace(/\s+/g, ' ').trim()
	})

/** The column's content edges: the list's box less its padding. */
async function column(page: Page) {
	return page.getByTestId('next-shopping-items').evaluate((list) => {
		const box = list.parentElement!.getBoundingClientRect()
		const style = getComputedStyle(list.parentElement!)
		return {
			left: box.left + parseFloat(style.paddingLeft),
			right: box.right - parseFloat(style.paddingRight),
		}
	})
}

for (const screen of SCREENS) {
	test.describe(`Shopping at ${screen.name}`, () => {
		test.use({
			viewport: { width: screen.width, height: screen.height },
			hasTouch: screen.touch,
		})

		test('a row reads on one line, and the checked rows gather under Checked with its count and Clear checked', async ({
			page,
			login,
		}) => {
			const user = await login()
			await seed(user, [
				{ name: 'Bread', quantity: '2' },
				{ name: 'Milk', quantity: '1' },
				{ name: 'Soap' },
				{ name: 'Rice', quantity: '1', checked: true },
			])
			await openShopping(page)
			await page.evaluate(() => document.fonts.ready)

			expect(await titleText(page)).toBe('Shopping')

			// The amount follows the name on its line, in a 56px row.
			const bread = row(page, 'Bread')
			const name = await bread.getByText('Bread', { exact: true }).boundingBox()
			const amount = await bread.getByText('2', { exact: true }).boundingBox()
			expect(
				Math.abs(name!.y + name!.height - amount!.y - amount!.height),
			).toBeLessThan(4)
			expect(amount!.x).toBeGreaterThan(name!.x + name!.width)
			expect((await bread.boundingBox())!.height).toBe(56)

			const heading = page.locator('[data-shopping-checked-heading]')
			await expect(
				heading.getByRole('heading', { name: 'Checked', exact: true }),
			).toBeVisible()
			await expect(heading.getByText('1 of 4', { exact: true })).toBeVisible()
			expect(await namesIn(page, 'checked')).toEqual(['Rice'])
			// Clear checked sits in the heading, and only there.
			const clear = page.getByRole('button', {
				name: 'Clear checked items from Next shop',
			})
			await expect(clear).toHaveCount(1)
			await expect(
				heading.getByRole('button', { name: /^Clear checked/ }),
			).toBeVisible()

			for (const item of ['Bread', 'Milk', 'Soap'])
				await press(
					row(page, item).getByRole('button', { name: `Check off ${item}` }),
					screen.touch,
				)
			await expect(page.getByText('Everything is checked')).toBeVisible()
			await expect.poll(() => titleText(page)).toBe('Shopping')
			await expect(
				page.getByText(
					'Clear the checked items when you are home, or add what you forgot.',
				),
			).toHaveCount(0)
			await expect(heading.getByText('4 of 4', { exact: true })).toBeVisible()
			await expect
				.poll(() => namesIn(page, 'checked'))
				// Each arrives at the top of Checked.
				.toEqual(['Soap', 'Milk', 'Bread', 'Rice'])
			await expect
				.poll(() => savedChecks(user.householdId))
				.toEqual({ Bread: true, Milk: true, Rice: true, Soap: true })

			await press(clear, screen.touch)
			await expect(row(page, 'Rice')).toBeHidden()
			await expect(heading).toBeHidden()
			await expect(page.getByText('Nothing in Next shop')).toBeVisible()
			await expect
				.poll(() => savedChecks(user.householdId), { timeout: 10_000 })
				.toEqual({})
		})

		test('the add row is 44px to a finger and compact with a mouse, with its + on the column’s edge', async ({
			page,
			login,
		}) => {
			const user = await login()
			// Seeding makes the user Pro, which brings the microphone in.
			await seed(user, [{ name: 'Bread', quantity: '2' }])
			if (screen.touch) {
				// Chromium can drop a touch screen's coarse pointer across a navigation.
				const cdp = await page.context().newCDPSession(page)
				await cdp.send('Emulation.setTouchEmulationEnabled', {
					enabled: true,
					maxTouchPoints: 5,
				})
			}
			await openShopping(page)
			expect(
				await page.evaluate(() => matchMedia('(pointer: coarse)').matches),
			).toBe(screen.touch)
			await page.evaluate(() => document.fonts.ready)
			const height = async (target: Locator) =>
				Math.round((await target.boundingBox())!.height)
			const right = (target: Locator) =>
				target.evaluate((el) => Math.round(el.getBoundingClientRect().right))

			const field = page.getByPlaceholder('Add an item…')
			const qty = page.getByRole('button', { name: '+ Qty' })
			const mic = page.getByRole('button', { name: 'Voice input' })
			const add = page.getByRole('button', { name: 'Add to Next shop' })
			expect([
				await height(field),
				await height(qty),
				await height(mic),
				await height(add),
			]).toEqual(screen.touch ? [44, 44, 44, 44] : [40, 20, 32, 32])
			// The + ends where every row's dots end: on the column's edge.
			const edge = Math.round((await column(page)).right)
			expect(await right(add.locator('svg'))).toBe(edge)
			expect(
				await right(
					row(page, 'Bread')
						.getByRole('button', { name: 'Item actions' })
						.locator('svg'),
				),
			).toBe(edge)

			// So does + Qty.
			if (screen.touch)
				expect((await qty.boundingBox())!.width).toBeGreaterThanOrEqual(44)

			await press(qty, screen.touch)
			const quantity = page.getByPlaceholder('Qty')
			const unit = page.getByPlaceholder('Unit')
			const hide = page.getByRole('button', { name: 'Hide', exact: true })
			expect([
				await height(quantity),
				await height(unit),
				await height(hide),
			]).toEqual(screen.touch ? [44, 44, 44] : [32, 32, 20])
			// Hide takes a finger's width too.
			if (screen.touch)
				expect((await hide.boundingBox())!.width).toBeGreaterThanOrEqual(44)
			// Hide's word ends on the edge; its tap area reaches past it.
			expect(
				await hide.evaluate((button) => {
					const range = document.createRange()
					range.selectNodeContents(button)
					return Math.round(range.getBoundingClientRect().right)
				}),
			).toBe(edge)
			// With a mouse the button is only its word, as before.
			expect(await right(hide)).toBe(screen.touch ? edge + 8 : edge)

			await field.fill('Lemons')
			await quantity.fill('3')
			await press(add, screen.touch)
			await expect(row(page, 'Lemons')).toBeVisible()
			await expect
				.poll(() =>
					prisma.shoppingListItem.findFirst({
						where: { name: 'Lemons', list: { householdId: user.householdId } },
						select: { quantity: true },
					}),
				)
				.toEqual({ quantity: '3' })
		})

		test('from 12 rows the search field waits behind a magnifier, opens focused with Done, and Escape puts it away', async ({
			page,
			login,
		}) => {
			const user = await login()
			await seed(
				user,
				Array.from({ length: 15 }, (_, index) => ({
					name: `${index < 3 ? 'lime' : 'pear'} ${index + 1}`,
					checked: index === 14,
				})),
			)
			await openShopping(page)
			const field = page.getByPlaceholder('Search Shopping…')
			const magnifier = page.getByRole('button', { name: 'Search Shopping' })
			await expect(field).toHaveCount(1)
			await expect(field).toBeHidden()
			await expect(magnifier).toHaveAttribute('aria-expanded', 'false')

			await press(magnifier, screen.touch)
			await expect(field).toBeFocused()
			await expect(page.getByRole('button', { name: 'Done' })).toBeVisible()
			if (!screen.touch) {
				// The pointer still rests on the magnifier, which shows no fill.
				expect(
					await magnifier.evaluate((b) => getComputedStyle(b).backgroundColor),
				).toBe('rgba(0, 0, 0, 0)')
			}
			await field.fill('lime')
			await expect(
				page.getByRole('group', { name: /Shopping item$/i }),
			).toHaveCount(3)
			// A search narrows the list, keeping the heading clean.
			expect(await titleText(page)).toBe('Shopping')

			await page.keyboard.press('Escape')
			await expect(field).toBeHidden()
			await expect(magnifier).toBeFocused()
			await expect(
				page.getByRole('group', { name: /Shopping item$/i }),
			).toHaveCount(15)

			await press(magnifier, screen.touch)
			await field.fill('pear')
			await press(page.getByRole('button', { name: 'Done' }), screen.touch)
			await expect(field).toBeHidden()
			await expect(
				page.getByRole('group', { name: /Shopping item$/i }),
			).toHaveCount(15)
		})

		test('a checked row keeps its place for half a second, then folds to the top of Checked', async ({
			page,
			login,
		}) => {
			const user = await login()
			await seed(user, [
				{ name: 'Apples' },
				{ name: 'Bread', checked: true },
				{ name: 'Rice' },
			])
			await page.clock.install()
			await openShopping(page)
			await pauseClock(page)

			const saved = page.waitForResponse(isCheckWrite)
			await press(
				row(page, 'Rice').getByRole('button', { name: 'Check off Rice' }),
				screen.touch,
			)
			await saved
			await expect(page.locator('[id^="check-status-"]')).toHaveCount(0)
			await page.clock.runFor(450)
			expect(await namesIn(page, 'to-buy')).toEqual(['Apples', 'Rice'])

			await page.clock.runFor(60)
			await expect(wrapperIn(page, 'to-buy', 'Rice')).toHaveAttribute(
				'data-hidden',
				'',
			)
			await advanceUntil(page, 'checked', ['Rice', 'Bread'])
			expect(await savedChecks(user.householdId)).toEqual({
				Apples: false,
				Bread: true,
				Rice: true,
			})
		})

		test('a second press in the same place inside the half second unchecks the same row', async ({
			page,
			login,
		}) => {
			const user = await login()
			await seed(user, [
				{ name: 'Apples' },
				{ name: 'Rice' },
				{ name: 'Soap' },
				{ name: 'Bread', checked: true },
			])
			await page.clock.install()
			await openShopping(page)
			await pauseClock(page)

			// Where Rice's check is now: if Rice moved, Soap would come up under it.
			const box = (await row(page, 'Rice')
				.getByRole('button', { name: 'Check off Rice' })
				.boundingBox())!
			const x = box.x + box.width / 2
			const y = box.y + box.height / 2
			const at = () =>
				screen.touch ? page.touchscreen.tap(x, y) : page.mouse.click(x, y)

			const first = page.waitForResponse(isCheckWrite)
			await at()
			await first
			// The first check has landed, so a row that moved now would have.
			await expect(page.locator('[id^="check-status-"]')).toHaveCount(0)
			const second = page.waitForResponse(isCheckWrite)
			await at()
			await second
			await expect(page.locator('[id^="check-status-"]')).toHaveCount(0)
			await page.clock.runFor(1500)
			expect(await namesIn(page, 'to-buy')).toEqual(['Apples', 'Rice', 'Soap'])
			expect(await namesIn(page, 'checked')).toEqual(['Bread'])
			expect(await savedChecks(user.householdId)).toEqual({
				Apples: false,
				Bread: true,
				Rice: false,
				Soap: false,
			})
		})

		test('a change from the other phone inside the half second does not move the row early', async ({
			page,
			login,
		}) => {
			const user = await login()
			await seed(user, [
				{ name: 'Apples' },
				{ name: 'Bread', checked: true },
				{ name: 'Rice' },
			])
			// The change arrives by the poll, whose timing the test controls.
			await page.route('**/resources/household-events', (route) =>
				route.abort(),
			)
			await page.clock.install()
			await openShopping(page)
			await pauseClock(page)

			await page.request.post('/shopping', {
				form: { intent: 'add', name: 'Cheese', originClientId: 'other-phone' },
			})
			const polled = page.waitForResponse((response) =>
				response.url().includes('/resources/household-events-poll'),
			)
			await page.clock.fastForward(30_100)
			await (await polled).finished()
			// The refresh now waits out a 500ms debounce. Check Rice 100ms in.
			await page.evaluate(() => 0)
			await page.clock.runFor(100)
			const saved = page.waitForResponse(isCheckWrite)
			await press(
				row(page, 'Rice').getByRole('button', { name: 'Check off Rice' }),
				screen.touch,
			)
			await saved

			const refreshed = page.waitForResponse(
				(response) =>
					response.request().method() === 'GET' &&
					response.url().includes('/shopping.data'),
			)
			await page.clock.runFor(450)
			await refreshed
			await expect(row(page, 'Cheese')).toBeVisible()
			expect(await namesIn(page, 'to-buy')).toEqual([
				'Apples',
				'Cheese',
				'Rice',
			])

			await page.clock.runFor(60)
			await advanceUntil(page, 'checked', ['Rice', 'Bread'])
		})

		test('a row checked from the keyboard keeps focus on its check once it has moved', async ({
			page,
			login,
		}) => {
			const user = await login()
			await seed(user, [{ name: 'Apples' }, { name: 'Rice' }, { name: 'Soap' }])
			await openShopping(page)
			await row(page, 'Rice')
				.getByRole('button', { name: 'Check off Rice' })
				.focus()
			await page.keyboard.press('Space')
			await expect.poll(() => namesIn(page, 'checked')).toEqual(['Rice'])
			await expect(
				row(page, 'Rice').getByRole('button', { name: 'Uncheck Rice' }),
			).toBeFocused()
			await expect
				.poll(() => savedChecks(user.householdId))
				.toEqual({ Apples: false, Rice: true, Soap: false })
		})
	})
}

const POPOVER_SCREENS = [
	...SCREENS,
	{ name: '768 with touch', width: 768, height: 1024, touch: true },
] as const
for (const screen of POPOVER_SCREENS) {
	test.describe(`Shopping's pickers at ${screen.name}`, () => {
		test.use({
			viewport: { width: screen.width, height: screen.height },
			hasTouch: screen.touch,
		})

		test('From Plan ends the title row and opens inside the column; From Staples is removed and Shopping | Staples switches cleanly', async ({
			page,
			login,
		}) => {
			const user = await login()
			await seed(user, [{ name: 'Bread' }])
			await prisma.householdIngredient.create({
				data: {
					householdId: user.householdId,
					displayName: 'Salt',
					canonicalKey: 'salt',
					isStaple: true,
				},
			})
			const recipe = await prisma.recipe.create({
				data: {
					title: 'Rice bowl',
					userId: user.id,
					householdId: user.householdId,
					ingredients: {
						create: { name: 'rice', amount: '1', unit: 'cup', order: 0 },
					},
				},
			})
			const now = new Date()
			const today = new Date(
				Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()),
			)
			await prisma.mealPlan.create({
				data: {
					householdId: user.householdId,
					weekStart: getWeekStart(today),
					meals: {
						create: {
							date: today,
							order: 0,
							recipeItems: {
								create: {
									order: 0,
									recipeId: recipe.id,
									recipeTitle: recipe.title,
									scaleMultiplier: 1,
								},
							},
						},
					},
				},
			})
			await openShopping(page)
			const edges = await column(page)
			const title = (await page
				.getByRole('heading', { level: 1 })
				.boundingBox())!
			await expect(
				page.getByRole('button', { name: /^From Staples/ }),
			).toHaveCount(0)
			const plan = page.getByRole('button', { name: /^From Plan/ })
			const planBox = (await plan.boundingBox())!
			// On the title's row, the last button ending on the content edge.
			expect(planBox.y).toBeLessThan(title.y + title.height)
			expect(Math.abs(planBox.x + planBox.width - edges.right)).toBeLessThan(1)

			const popover = page.locator('[data-radix-popper-content-wrapper] > *')
			await press(plan, screen.touch)
			await expect(page.locator('#plan-picker-title')).toBeVisible()
			// Measured once its zoom has settled.
			await animationsFinished(page)
			const box = (await popover.boundingBox())!
			expect(box.x).toBeGreaterThanOrEqual(edges.left - 0.5)
			expect(box.x + box.width).toBeLessThanOrEqual(edges.right + 0.5)
			await page.keyboard.press('Escape')
			await expect(popover).toHaveCount(0)

			// Desktop header has 3 links (Recipes, Plan, Shopping); no Staples link.
			const headerNav = page.getByRole('navigation', { name: 'Main' })
			await expect(
				headerNav.getByRole('link', { name: 'Recipes', exact: true }),
			).toBeVisible()
			await expect(
				headerNav.getByRole('link', { name: 'Plan', exact: true }),
			).toBeVisible()
			const shoppingHeaderLink = headerNav.getByRole('link', {
				name: 'Shopping',
				exact: true,
			})
			await expect(shoppingHeaderLink).toBeVisible()
			await expect(
				headerNav.getByRole('link', { name: 'Staples', exact: true }),
			).toHaveCount(0)

			// Switch Shopping -> Staples via the segmented switch; Shopping stays active.
			const switcher = page.getByRole('navigation', {
				name: 'Shopping and Staples',
			})
			await press(
				switcher.getByRole('link', { name: 'Staples', exact: true }),
				screen.touch,
			)
			await expect(page).toHaveURL('/staples')
			await expect(shoppingHeaderLink).toHaveAttribute('aria-current', 'page')
			await expect(page.getByText('Salt', { exact: true })).toBeVisible()

			await press(
				switcher.getByRole('link', { name: 'Shopping', exact: true }),
				screen.touch,
			)
			await expect(page).toHaveURL('/shopping')
			await expect(shoppingHeaderLink).toHaveAttribute('aria-current', 'page')
		})
	})
}
