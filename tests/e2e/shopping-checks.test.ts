import { type Page } from '@playwright/test'
import { prisma } from '#app/utils/db.server.ts'
import { expect, openShopping, test } from '#tests/playwright-utils.ts'

async function setup({
	id: userId,
	householdId,
}: {
	id: string
	householdId: string
}) {
	const list = await prisma.shoppingList.create({
		data: {
			userId,
			householdId,
			items: {
				create: [
					{ name: 'Rice', quantity: '200', unit: 'g' },
					{ name: 'Bread', checked: true },
				],
			},
		},
		include: { items: true },
	})
	return { rice: list.items.find((item) => item.name === 'Rice')! }
}

const riceRow = (page: Page) =>
	page.getByRole('group', { name: 'Rice shopping item' })

function responseGate() {
	let resolve!: () => void
	const promise = new Promise<void>((done) => {
		resolve = done
	})
	return { promise, resolve }
}

for (const outcome of ['deleted', 'signed out']) {
	test(`checking stops when the item is ${outcome}`, async ({
		page,
		login,
	}) => {
		const user = await login()
		const { rice } = await setup(user)
		await openShopping(page)
		if (outcome === 'deleted')
			await prisma.shoppingListItem.delete({ where: { id: rice.id } })
		else await prisma.session.deleteMany({ where: { userId: user.id } })
		await riceRow(page)
			.getByRole('button', { name: /^Check off / })
			.click()
		await expect(page.getByRole('alert')).toContainText(
			outcome === 'deleted' ? 'This item was removed' : 'Reload Shopping',
		)
		await expect(
			page.getByRole('button', { name: 'Retry', exact: true }),
		).toBeHidden()
		if (outcome === 'deleted') await expect(riceRow(page)).toBeHidden()
		else
			await expect(
				riceRow(page).getByRole('button', { name: /^Check off / }),
			).toBeVisible()
	})
}

test('a failed write is retried once after confirming its original requirement', async ({
	page,
	login,
}) => {
	await setup(await login())
	await openShopping(page)
	const requests: string[] = []
	await page.route('**/resources/shopping-check?*', (route) => {
		requests.push(route.request().method())
		return requests.length === 1 ? route.abort() : route.continue()
	})
	await riceRow(page)
		.getByRole('button', { name: /^Check off / })
		.click()
	await expect(riceRow(page).getByRole('status')).toBeHidden()
	await expect(
		riceRow(page).getByRole('button', { name: /^Uncheck / }),
	).toBeVisible()
	expect(requests).toEqual(['POST', 'GET', 'POST'])
})

test('a failed check yields to changed household data on background refresh', async ({
	page,
	login,
}) => {
	const { rice } = await setup(await login())
	await openShopping(page)
	await page.route('**/resources/shopping-check?*', (route) => route.abort())
	await riceRow(page)
		.getByRole('button', { name: /^Check off / })
		.click()
	await expect(riceRow(page).getByRole('alert')).toBeVisible()
	await prisma.shoppingListItem.update({
		where: { id: rice.id },
		data: { quantity: '600' },
	})
	await page.request.post('/shopping', {
		form: { intent: 'add', name: 'Apples', originClientId: 'another-device' },
	})
	await expect(riceRow(page)).toContainText('600 g')
	await expect(
		riceRow(page).getByRole('button', { name: /^Check off / }),
	).toBeVisible()
	await expect(
		riceRow(page).getByRole('button', { name: 'Retry' }),
	).toBeHidden()
	await expect(page.getByRole('alert')).toContainText('This item changed')
})

test('failed checks survive refresh, Clear checked, and tab switches without discarding', async ({
	page,
	login,
}) => {
	const { rice } = await setup(await login())
	await page.setViewportSize({ width: 390, height: 844 })
	await openShopping(page)
	await page.route('**/resources/shopping-check?*', (route) => route.abort())
	await riceRow(page)
		.getByRole('button', { name: /^Check off / })
		.click()
	await expect(riceRow(page).getByRole('alert')).toContainText(
		'Couldn’t confirm this check',
	)
	await page.screenshot({
		path: test.info().outputPath('failed-check.png'),
		fullPage: true,
	})
	await expect(
		page.getByRole('heading', { level: 1, name: /^Shopping/ }),
	).toBeVisible()
	const clearChecked = page.getByRole('button', {
		name: 'Clear checked items from Next shop',
	})
	await clearChecked.click()
	await expect(
		page.getByRole('group', { name: 'Bread shopping item' }),
	).toBeHidden()
	await expect(riceRow(page).getByRole('alert')).toBeVisible()

	// Leaving Shopping succeeds on the first tap with no discard warning.
	await page
		.getByRole('link', { name: 'Recipes', exact: true })
		.filter({ visible: true })
		.click()
	await expect(page).toHaveURL('/recipes')
	await expect(
		page.getByText(/aren’t confirmed. Tap again to leave/),
	).toBeHidden()

	// Returning to Shopping keeps the unconfirmed check and Retry button.
	await page.unroute('**/resources/shopping-check?*')
	await page
		.getByRole('link', { name: 'Shopping', exact: true })
		.filter({ visible: true })
		.click()
	await expect(page).toHaveURL('/shopping')
	await expect(riceRow(page).getByRole('alert')).toBeVisible()
	await riceRow(page)
		.getByRole('button', { name: 'Retry', exact: true })
		.click()
	await expect(riceRow(page).getByRole('alert')).toBeHidden()
	await expect
		.poll(() =>
			prisma.shoppingListItem.findUnique({
				where: { id: rice.id },
				select: { checked: true },
			}),
		)
		.toEqual({ checked: true })
})

test('leaving Shopping with unconfirmed checks succeeds on first tap and keeps them on return', async ({
	page,
	login,
}) => {
	await setup(await login())
	await page.setViewportSize({ width: 390, height: 844 })
	await openShopping(page)
	await page.route('**/resources/shopping-check?*', (route) => route.abort())
	await riceRow(page)
		.getByRole('button', { name: /^Check off / })
		.click()
	await expect(riceRow(page).getByRole('alert')).toBeVisible()

	const tab = (name: string) =>
		page.getByRole('link', { name, exact: true }).filter({ visible: true })

	// First tap leaves immediately with no warning.
	await tab('Recipes').click()
	await expect(page).toHaveURL('/recipes')
	await expect(
		page.getByText(/aren’t confirmed. Tap again to leave/),
	).toBeHidden()

	// Returning while still failing keeps the pending check and Retry button.
	await tab('Shopping').click()
	await expect(page).toHaveURL('/shopping')
	await expect(riceRow(page).getByRole('alert')).toBeVisible()
	await expect(
		riceRow(page).getByRole('button', { name: 'Retry', exact: true }),
	).toBeVisible()
})

for (const laterChange of [false, true]) {
	test(`lost response reconciles before replay${laterChange ? ' and respects a later device change' : ''}`, async ({
		page,
		login,
	}) => {
		const { rice } = await setup(await login())
		await openShopping(page)
		let writes = 0
		await page.route('**/resources/shopping-check?*', async (route) => {
			if (route.request().method() !== 'POST') return route.continue()
			writes++
			const response = await route.fetch()
			const { item } = await response.json()
			if (laterChange) {
				await page.request.post('/resources/shopping-check', {
					form: {
						itemId: rice.id,
						checked: 'false',
						observedVersion: String(item.checkVersion),
						mutationId: 'other-device-uncheck',
						originClientId: 'other-device',
					},
				})
			}
			await route.abort()
		})
		await riceRow(page)
			.getByRole('button', { name: /^Check off / })
			.click()
		await expect(riceRow(page).getByRole('status')).toBeHidden()
		await expect(
			riceRow(page).getByRole('button', {
				name: laterChange ? /^Check off / : /^Uncheck /,
				exact: true,
			}),
		).toHaveAttribute('aria-pressed', String(!laterChange))
		if (laterChange)
			await expect(page.getByRole('alert')).toContainText('This item changed')
		expect(writes).toBe(1)
		await expect
			.poll(() =>
				prisma.shoppingListItem.findUnique({
					where: { id: rice.id },
					select: { checked: true },
				}),
			)
			.toEqual({ checked: !laterChange })
	})
}

test('rapid taps coalesce while background refresh cannot overwrite pending intent', async ({
	page,
	login,
}) => {
	const { rice } = await setup(await login())
	await page.setViewportSize({ width: 390, height: 844 })
	await openShopping(page)
	const rowHeight = (await riceRow(page).boundingBox())!.height
	let release!: () => void
	const held = new Promise<void>((resolve) => {
		release = resolve
	})
	let committed!: () => void
	const didCommit = new Promise<void>((resolve) => {
		committed = resolve
	})
	let writes = 0
	await page.route('**/resources/shopping-check?*', async (route) => {
		if (route.request().method() !== 'POST') return route.continue()
		writes++
		if (writes > 1) return route.continue()
		const response = await route.fetch()
		committed()
		await held
		await route.fulfill({ response })
	})
	await riceRow(page)
		.getByRole('button', { name: /^Check off / })
		.click()
	await didCommit
	await riceRow(page)
		.getByRole('button', { name: /^Uncheck / })
		.click()
	await page.request.post('/shopping', {
		form: { intent: 'add', name: 'Apples', originClientId: 'other-device' },
	})
	await expect(
		page.getByRole('group', { name: 'Apples shopping item' }),
	).toBeVisible()
	await expect(
		riceRow(page).getByRole('button', { name: /^Check off / }),
	).toHaveAttribute('aria-pressed', 'false')
	await expect(riceRow(page).getByRole('status')).toBeVisible()
	expect((await riceRow(page).boundingBox())!.height).toBe(rowHeight)
	await expect(
		riceRow(page).getByRole('button', { name: /^Check off / }),
	).toHaveAttribute('aria-busy', 'true')
	await page.screenshot({
		path: test.info().outputPath('pending-check.png'),
		fullPage: true,
	})
	release()
	await expect(riceRow(page).getByRole('status')).toBeHidden()
	expect(writes).toBe(2)
	await expect
		.poll(() =>
			prisma.shoppingListItem.findUnique({
				where: { id: rice.id },
				select: { checked: true },
			}),
		)
		.toEqual({ checked: false })
})

test('reversing an uncertain check cannot be undone by its delayed original request', async ({
	page,
	login,
}) => {
	const { rice } = await setup(await login())
	await openShopping(page)
	const failed = responseGate()
	let delayedForm: Record<string, string> | undefined
	await page.route('**/resources/shopping-check?*', async (route) => {
		if (route.request().method() !== 'POST' || delayedForm)
			return route.continue()
		delayedForm = Object.fromEntries(
			new URLSearchParams(route.request().postData()!),
		)
		await failed.promise
		await route.abort()
	})
	await riceRow(page)
		.getByRole('button', { name: /^Check off / })
		.click()
	await expect.poll(() => delayedForm).toBeDefined()
	await riceRow(page)
		.getByRole('button', { name: /^Uncheck / })
		.click()
	failed.resolve()
	await expect(riceRow(page).getByRole('status')).toBeHidden()
	await expect(riceRow(page).getByRole('alert')).toBeHidden()

	// Losing the response does not cancel server work. Deliver that same
	// original request only after the page has declared the reversal settled.
	await page.request.post('/resources/shopping-check', { form: delayedForm! })
	expect(
		await prisma.shoppingListItem.findUniqueOrThrow({
			where: { id: rice.id },
			select: { checked: true },
		}),
	).toEqual({ checked: false })
	await expect(
		riceRow(page).getByRole('button', { name: /^Check off / }),
	).toHaveAttribute('aria-pressed', 'false')
})

test('a late successful response yields to a newer requirement already refreshed on the page', async ({
	page,
	login,
}) => {
	const { rice } = await setup(await login())
	await openShopping(page)
	const committed = responseGate()
	const release = responseGate()
	await page.route('**/resources/shopping-check?*', async (route) => {
		const response = await route.fetch()
		committed.resolve()
		await release.promise
		await route.fulfill({ response })
	})
	await riceRow(page)
		.getByRole('button', { name: /^Check off / })
		.click()
	await committed.promise
	await prisma.shoppingListItem.update({
		where: { id: rice.id },
		data: { quantity: '600', checked: false },
	})
	await page.request.post('/shopping', {
		form: { intent: 'add', name: 'Apples', originClientId: 'another-device' },
	})
	await expect(
		page.getByRole('group', { name: 'Apples shopping item' }),
	).toBeVisible()
	await expect(riceRow(page)).toContainText('200 g')
	await expect(riceRow(page).getByRole('status')).toBeVisible()
	release.resolve()
	await expect(riceRow(page).getByRole('status')).toBeHidden()
	await expect(riceRow(page)).toContainText('600 g')
	await expect(
		riceRow(page).getByRole('button', { name: /^Check off / }),
	).toHaveAttribute('aria-pressed', 'false')
	await expect(page.getByRole('alert')).toContainText('This item changed')
})

test('stalled writes have a deadline and stop after one unsuccessful automatic replay', async ({
	page,
	login,
}) => {
	await setup(await login())
	await page.clock.install()
	await openShopping(page)
	const requests: string[] = []
	await page.route('**/resources/shopping-check?*', (route) => {
		requests.push(route.request().method())
		if (route.request().method() === 'GET') return route.continue()
		// Intentionally never answer either write; the browser must abort it.
	})
	await riceRow(page)
		.getByRole('button', { name: /^Check off / })
		.click()
	await expect.poll(() => requests).toEqual(['POST'])
	await page.clock.fastForward(8_100)
	await expect.poll(() => requests).toEqual(['POST', 'GET', 'POST'])
	await page.clock.fastForward(8_100)
	await expect(riceRow(page).getByRole('alert')).toContainText(
		'Couldn’t confirm this check',
	)
	await page.clock.fastForward(60_000)
	expect(requests).toEqual(['POST', 'GET', 'POST', 'GET'])
	await expect(
		riceRow(page).getByRole('button', { name: 'Retry' }),
	).toBeVisible()
})

for (const fallback of [false, true]) {
	test(`same account on desktop and phone receives additions, checks and clears via ${fallback ? 'polling' : 'SSE'}`, async ({
		page,
		login,
	}) => {
		test.setTimeout(45_000)
		const { rice } = await setup(await login())
		await openShopping(page)
		const phone = await page.context().newPage()
		await phone.setViewportSize({ width: 390, height: 844 })
		if (fallback) {
			await phone.clock.install()
			await phone.route('**/resources/household-events', (route) =>
				route.abort(),
			)
		}
		await openShopping(phone)
		async function catchUp() {
			if (fallback) {
				await phone.clock.fastForward(30_100)
				await phone.waitForTimeout(100)
				await phone.clock.fastForward(600)
			}
		}
		await page
			.getByPlaceholder('Add an item…')
			.filter({ visible: true })
			.fill('Apples')
		await page
			.getByRole('button', { name: 'Add to Next shop' })
			.filter({ visible: true })
			.click()
		await expect(
			page.getByRole('group', { name: 'Apples shopping item' }),
		).toBeVisible()
		await catchUp()
		await expect(
			phone.getByRole('group', { name: 'Apples shopping item' }),
		).toBeVisible()
		await expect(
			page.getByPlaceholder('Add an item…').filter({ visible: true }),
		).toHaveValue('')
		let originRefreshes = 0
		const countOriginRefresh = (request: {
			method(): string
			url(): string
		}) => {
			if (
				request.method() === 'GET' &&
				request.url().includes('/shopping.data')
			)
				originRefreshes++
		}
		page.on('request', countOriginRefresh)
		await riceRow(page)
			.getByRole('button', { name: /^Check off / })
			.click()
		await expect(riceRow(page).getByRole('status')).toBeHidden()
		await catchUp()
		await expect(
			riceRow(phone).getByRole('button', { name: /^Uncheck / }),
		).toBeVisible()
		expect(originRefreshes).toBe(0)
		// Its half second up, it folds into Checked.
		await expect(
			page.locator('[data-shopping-group="checked"]').filter({
				has: page.getByRole('group', { name: 'Rice shopping item' }),
			}),
		).toBeVisible()
		page.off('request', countOriginRefresh)
		const clearChecked = page.getByRole('button', {
			name: 'Clear checked items from Next shop',
		})
		await clearChecked.click()
		await expect(riceRow(page)).toBeHidden()
		// Cleared once its Undo toast has gone; the phone hears of it then.
		await expect
			.poll(() => prisma.shoppingListItem.count({ where: { id: rice.id } }), {
				timeout: 10_000,
			})
			.toBe(0)
		await catchUp()
		await expect(riceRow(phone)).toBeHidden()
		await phone.close()
	})
}

test.describe('the check square on a phone', () => {
	test.use({ viewport: { width: 390, height: 844 } })

	const square = (page: Page, name: string) =>
		page
			.getByRole('group', { name: `${name} shopping item` })
			.getByRole('button', { name: /^(Check off|Uncheck) / })
			.locator('> span')
			.first()
	const scale = (page: Page, name: string) =>
		square(page, name).evaluate((element) => {
			const value = getComputedStyle(element).scale
			return value === 'none' ? 1 : Number.parseFloat(value)
		})
	const afterTwoFrames = (page: Page) =>
		page.evaluate(
			() =>
				new Promise((resolve) =>
					requestAnimationFrame(() => requestAnimationFrame(resolve)),
				),
		)

	test('presses under the finger and lets go without checking when the press slides off', async ({
		page,
		login,
	}) => {
		const user = await login()
		const { rice } = await setup(user)
		await openShopping(page)
		const box = (await square(page, 'Rice').boundingBox())!
		await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
		await page.mouse.down()
		await expect.poll(() => scale(page, 'Rice')).toBeCloseTo(0.97, 3)
		// Slide off the row to the top of the page before letting go.
		await page.mouse.move(box.x + box.width / 2, 5)
		await page.mouse.up()
		await expect.poll(() => scale(page, 'Rice')).toBe(1)
		await expect(
			riceRow(page).getByRole('button', { name: /^Check off / }),
		).toHaveAttribute('aria-pressed', 'false')
		expect(
			(
				await prisma.shoppingListItem.findUniqueOrThrow({
					where: { id: rice.id },
				})
			).checked,
		).toBe(false)
	})

	test('a row still being added shows no press', async ({ page, login }) => {
		const user = await login()
		await setup(user)
		const addHeld = responseGate()
		await page.route('**/shopping*', async (route) => {
			const request = route.request()
			const form =
				request.method() === 'POST'
					? (request.postDataJSON() as Record<string, unknown>)
					: null
			if (form?.intent === 'add') await addHeld.promise
			await route.continue()
		})
		// Quick add is inline at desktop width; the press is checked on the phone.
		await page.setViewportSize({ width: 1280, height: 800 })
		await openShopping(page)
		await page
			.getByPlaceholder(/add an item/i)
			.filter({ visible: true })
			.fill('Bananas')
		await page.getByRole('button', { name: /add to next shop/i }).click()
		await page.setViewportSize({ width: 390, height: 844 })
		const pending = page
			.getByRole('group', { name: 'Bananas shopping item' })
			.getByRole('button', { name: /^Check off / })
		await expect(pending).toBeDisabled()
		const box = (await square(page, 'Bananas').boundingBox())!
		await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
		await page.mouse.down()
		// Chromium marks a disabled button :active, so a press would show here.
		await afterTwoFrames(page)
		expect(await scale(page, 'Bananas')).toBe(1)
		await page.mouse.up()
		addHeld.resolve()
		await expect(pending).toBeEnabled()
		await expect(pending).toHaveAttribute('aria-pressed', 'false')
		const bananas = await prisma.shoppingListItem.findMany({
			where: { name: 'Bananas', list: { householdId: user.householdId } },
		})
		expect(bananas.map((item) => item.checked)).toEqual([false])
	})
})

test('an edit saved after the row changed is refused, then saves once the new amount has been seen', async ({
	page,
	login,
}) => {
	const user = await login()
	const { rice } = await setup(user)
	const meal = await prisma.meal.create({
		data: {
			mealPlan: {
				create: {
					householdId: user.householdId,
					weekStart: new Date('2026-11-16'),
				},
			},
			date: new Date('2026-11-17'),
			order: 0,
		},
	})
	await page.setViewportSize({ width: 390, height: 844 })
	await openShopping(page)
	await riceRow(page).getByRole('button', { name: 'Item actions' }).click()
	await page.getByRole('menuitem', { name: 'Edit', exact: true }).click()
	const sheet = page.getByRole('dialog', { name: 'Edit item' })
	await expect(sheet).toBeVisible()

	// Another member's Meal adds rice to this row while the sheet is open.
	await prisma.mealShoppingContribution.create({
		data: {
			mealId: meal.id,
			itemId: rice.id,
			canonicalName: 'rice',
			name: 'rice',
			quantity: '300',
			unit: 'g',
		},
	})
	// The open page hears about another device's change and reloads the list
	// under the sheet. The save still answers to the row Edit opened on.
	await page.request.post('/shopping', {
		form: { intent: 'add', name: 'Apples', originClientId: 'another-device' },
	})
	await expect(riceRow(page)).toContainText('500 g')
	const quantity = sheet.getByRole('textbox', { name: 'Quantity' })
	await quantity.fill('250')
	await sheet.getByRole('button', { name: 'Save' }).click()

	await expect(sheet.getByRole('alert')).toHaveText(
		'This item changed. It now says 500 g, with 300 g from Meals.',
	)
	await expect(quantity).toHaveValue('250')
	await expect(riceRow(page)).toContainText('500 g')
	expect(
		await prisma.shoppingListItem.findUniqueOrThrow({
			where: { id: rice.id },
			select: {
				quantity: true,
				_count: { select: { mealContributions: true } },
			},
		}),
	).toEqual({ quantity: '200', _count: { mealContributions: 1 } })

	// With the new amount shown, saving again changes the typed amount and
	// keeps the Meal's.
	await sheet.getByRole('button', { name: 'Save' }).click()
	await expect(sheet).toBeHidden()
	await expect(riceRow(page)).toContainText('550 g')
	expect(
		await prisma.shoppingListItem.findUniqueOrThrow({
			where: { id: rice.id },
			select: {
				quantity: true,
				_count: { select: { mealContributions: true } },
			},
		}),
	).toEqual({ quantity: '250', _count: { mealContributions: 1 } })
})

async function takeWorkerControl(page: Page) {
	await page.evaluate(() => navigator.serviceWorker.ready)
	if (
		!(await page.evaluate(() => Boolean(navigator.serviceWorker.controller)))
	) {
		await page.reload()
	}
	await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller))
	const source = await (await page.request.get('/sw.js')).text()
	const list = source.match(/const CURRENT_ASSET_PATHS = new Set\((\[.*?\])\)/s)
	expect(list, 'sw.js lists the current build assets').not.toBeNull()
	const scripts = (JSON.parse(list![1]!) as string[]).filter((path) =>
		path.endsWith('.js'),
	)
	await expect
		.poll(
			() =>
				page.evaluate(async (paths) => {
					const name = (await caches.keys()).find((key) =>
						key.startsWith('qm-static-'),
					)
					if (!name) return paths.length
					const cache = await caches.open(name)
					let missing = 0
					for (const path of paths) if (!(await cache.match(path))) missing++
					return missing
				}, scripts),
			{ timeout: 30_000 },
		)
		.toBe(0)
}

async function waitForCachedRouteData(page: Page, pathname: string) {
	await expect
		.poll(() =>
			page.evaluate(async (path) => {
				for (const name of await caches.keys()) {
					if (!name.startsWith('qm-data-')) continue
					const keys = await (await caches.open(name)).keys()
					if (keys.some((key) => new URL(key.url).pathname === path)) {
						return true
					}
				}
				return false
			}, pathname),
		)
		.toBe(true)
}

async function countOutboxRecords(page: Page) {
	return page.evaluate(
		() =>
			new Promise<number>((resolve) => {
				const request = indexedDB.open('qm-shopping-outbox', 1)
				request.onupgradeneeded = () => {
					const db = request.result
					if (!db.objectStoreNames.contains('mutations')) {
						const store = db.createObjectStore('mutations', { keyPath: 'key' })
						store.createIndex('byScope', 'scopeKey', { unique: false })
					}
				}
				request.onerror = () => resolve(0)
				request.onsuccess = () => {
					const db = request.result
					if (!db.objectStoreNames.contains('mutations')) {
						db.close()
						resolve(0)
						return
					}
					const tx = db.transaction('mutations', 'readonly')
					const count = tx.objectStore('mutations').count()
					count.onsuccess = () => {
						db.close()
						resolve(count.result)
					}
					count.onerror = () => {
						db.close()
						resolve(0)
					}
				}
			}),
	)
}

test('offline checks and quick-adds survive tab switches and auto-flush on reconnect', async ({
	page,
	context,
	login,
}) => {
	test.setTimeout(60_000)
	const user = await login()
	const { rice } = await setup(user)
	await page.setViewportSize({ width: 390, height: 844 })
	await openShopping(page)
	await takeWorkerControl(page)

	// Warm both Recipes and Shopping .data caches for offline tab switching.
	const tab = (name: string) =>
		page.getByRole('link', { name, exact: true }).filter({ visible: true })
	await tab('Recipes').click()
	await expect(page).toHaveURL('/recipes')
	await waitForCachedRouteData(page, '/recipes.data')
	await tab('Shopping').click()
	await expect(page).toHaveURL('/shopping')
	await expect(riceRow(page)).toBeVisible()

	await context.setOffline(true)
	await expect(page.getByText("You're offline")).toBeVisible()
	await page.getByRole('button', { name: 'Close toast' }).click()
	await expect(page.getByText("You're offline")).toBeHidden()

	// Check off Rice and quick-add Apples while offline.
	await riceRow(page)
		.getByRole('button', { name: /^Check off / })
		.click()
	await expect(
		riceRow(page).getByRole('button', { name: /^Uncheck / }),
	).toHaveAttribute('aria-pressed', 'true')

	await page.getByRole('button', { name: 'Add an item' }).click()
	const sheet = page.getByRole('dialog', { name: 'Add to Shopping' })
	await sheet.getByPlaceholder('Add an item…').fill('Apples')
	await sheet.getByRole('button', { name: 'Add to Next shop' }).click()
	await expect(
		page.getByRole('group', { name: 'Apples shopping item' }),
	).toBeVisible()
	await sheet.getByRole('button', { name: 'Close' }).click()

	// Switch tabs away and back offline: no discard warning, both changes remain.
	await tab('Recipes').click()
	await expect(page).toHaveURL('/recipes')
	await expect(
		page.getByText(/aren’t confirmed. Tap again to leave/),
	).toBeHidden()
	await tab('Shopping').click()
	await expect(page).toHaveURL('/shopping')
	await expect(
		riceRow(page).getByRole('button', { name: /^Uncheck / }),
	).toHaveAttribute('aria-pressed', 'true')
	await expect(
		page.getByRole('group', { name: 'Apples shopping item' }),
	).toBeVisible()
	await expect.poll(() => countOutboxRecords(page)).toBe(2)

	// Reconnect: both auto-flush and persist to SQLite without manual retries.
	await context.setOffline(false)
	await expect
		.poll(() =>
			prisma.shoppingListItem.findUnique({
				where: { id: rice.id },
				select: { checked: true },
			}),
		)
		.toEqual({ checked: true })
	await expect
		.poll(() =>
			prisma.shoppingListItem.count({
				where: { name: 'Apples', list: { householdId: user.householdId } },
			}),
		)
		.toBe(1)
	await expect.poll(() => countOutboxRecords(page)).toBe(0)
})

test('offline check protects against version conflict when another member edits the row', async ({
	page,
	context,
	login,
}) => {
	const user = await login()
	const { rice } = await setup(user)
	await page.setViewportSize({ width: 390, height: 844 })
	await openShopping(page)

	await context.setOffline(true)
	await expect(page.getByText("You're offline")).toBeVisible()
	await page.getByRole('button', { name: 'Close toast' }).click()
	await expect(page.getByText("You're offline")).toBeHidden()
	await riceRow(page)
		.getByRole('button', { name: /^Check off / })
		.click()
	await expect.poll(() => countOutboxRecords(page)).toBe(1)

	// Another Household member edits Rice's amount while this phone is offline.
	await prisma.shoppingListItem.update({
		where: { id: rice.id },
		data: { quantity: '750', checked: false },
	})

	await context.setOffline(false)
	await expect(page.getByRole('alert')).toContainText('This item changed')
	await expect(riceRow(page)).toContainText('750 g')
	expect(
		await prisma.shoppingListItem.findUniqueOrThrow({
			where: { id: rice.id },
			select: { checked: true, quantity: true },
		}),
	).toEqual({ checked: false, quantity: '750' })
	await expect.poll(() => countOutboxRecords(page)).toBe(0)
})

test('logout clears the IndexedDB Shopping outbox', async ({
	page,
	context,
	login,
}) => {
	await setup(await login())
	await page.setViewportSize({ width: 390, height: 844 })
	await openShopping(page)

	await context.setOffline(true)
	await expect(page.getByText("You're offline")).toBeVisible()
	await page.getByRole('button', { name: 'Close toast' }).click()
	await expect(page.getByText("You're offline")).toBeHidden()
	await riceRow(page)
		.getByRole('button', { name: /^Check off / })
		.click()
	await expect.poll(() => countOutboxRecords(page)).toBe(1)

	// Keep the check from flushing before logout so logout actually clears a record.
	await page.route('**/resources/shopping-check?*', (route) => route.abort())
	await context.setOffline(false)
	await page.goto('/settings/profile')
	await expect.poll(() => countOutboxRecords(page)).toBe(1)
	await page.getByRole('button', { name: /Log out/i }).click()
	await expect(page).toHaveURL('/')
	await expect.poll(() => countOutboxRecords(page)).toBe(0)
})
