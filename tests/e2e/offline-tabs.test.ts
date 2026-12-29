import { type Page, type Request } from '@playwright/test'
import { prisma } from '#app/utils/db.server.ts'
import { SHELL_UA } from '#tests/native-shell.ts'
import {
	animationsFinished,
	expect,
	test,
	waitForHydration,
} from '#tests/playwright-utils.ts'

test.use({ userAgent: SHELL_UA, viewport: { width: 390, height: 844 } })

const NOT_LOADED_YET = /hasn.t been loaded on this device yet/

async function takeControl(page: Page) {
	await page.goto('/plan')
	await page.evaluate(() => navigator.serviceWorker.ready)
	// The worker does not claim the page that installed it; a first
	// registration takes control at the next document load.
	if (
		!(await page.evaluate(() => Boolean(navigator.serviceWorker.controller)))
	) {
		await page.reload()
	}
	await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller))
}

/** Waits until every JavaScript file of this build is in the static cache. */
async function waitForWarmWorker(page: Page) {
	const source = await (await page.request.get('/sw.js')).text()
	const list = source.match(/const CURRENT_ASSET_PATHS = new Set\((\[.*?\])\)/s)
	expect(list, 'sw.js lists the current build assets').not.toBeNull()
	const scripts = (JSON.parse(list![1]!) as string[]).filter((path) =>
		path.endsWith('.js'),
	)
	expect(scripts.some((path) => path.startsWith('/assets/shopping-'))).toBe(
		true,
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
			{ message: 'every current .js asset is cached', timeout: 30_000 },
		)
		.toBe(0)
}

/** Waits until the worker has stored a tab's Route data for this session. */
async function waitForCachedData(page: Page, pathname: string) {
	await expect
		.poll(
			() =>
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
			{ message: `the worker cached ${pathname}` },
		)
		.toBe(true)
}

function bottomNav(page: Page) {
	return page
		.getByRole('navigation', { name: 'Main' })
		.filter({ has: page.getByRole('link', { name: 'Shopping', exact: true }) })
}

function tab(page: Page, label: 'Recipes' | 'Plan' | 'Shopping' | 'Settings') {
	return bottomNav(page).getByRole('link', { name: label, exact: true })
}

function shoppingViewLink(page: Page, label: 'Shopping' | 'Staples') {
	return page
		.getByRole('navigation', { name: 'Shopping and Staples' })
		.getByRole('link', { name: label, exact: true })
}

async function seedHousehold(user: { id: string; householdId: string }) {
	await prisma.householdIngredient.create({
		data: {
			householdId: user.householdId,
			displayName: 'Oat milk',
			canonicalKey: 'oat milk',
			isStaple: true,
		},
	})
	await prisma.shoppingList.create({
		data: {
			userId: user.id,
			householdId: user.householdId,
			items: { create: { name: 'Lemons' } },
		},
	})
}

test('offline, a tab keeps the app and its tab bar, and retries by itself once back online', async ({
	page,
	context,
	login,
}) => {
	test.setTimeout(60_000)
	const user = await login()
	await seedHousehold(user)
	await takeControl(page)
	await expect(
		page.getByRole('heading', { level: 1, name: 'Plan', exact: true }),
	).toBeVisible()
	await waitForWarmWorker(page)

	await tab(page, 'Recipes').click()
	// The list's own title, not the offline notice's heading.
	await expect(
		page
			.getByRole('navigation', { name: 'Library' })
			.getByRole('heading', { name: 'Recipes' }),
	).toBeVisible()
	await waitForCachedData(page, '/recipes.data')

	const navigations: string[] = []
	const failedAssets: string[] = []
	page.on('request', (request: Request) => {
		if (request.isNavigationRequest()) navigations.push(request.url())
	})
	// An uncached chunk offline fails as a request, not as a response.
	page.on('requestfailed', (request) => {
		const url = new URL(request.url())
		if (url.pathname.startsWith('/assets/')) failedAssets.push(url.pathname)
	})

	await context.setOffline(true)

	// A tab visited this session shows its content.
	await tab(page, 'Plan').click()
	await expect(
		page.getByRole('heading', { level: 1, name: 'Plan', exact: true }),
	).toBeVisible()
	await tab(page, 'Recipes').click()
	await expect(
		page
			.getByRole('navigation', { name: 'Library' })
			.getByRole('heading', { name: 'Recipes' }),
	).toBeVisible()
	await expect(bottomNav(page)).toBeVisible()

	// A tab never loaded shows the notice, inside the app, without a reload.
	await tab(page, 'Shopping').click()
	await expect(page).toHaveURL('/shopping')
	await expect(page.getByText(NOT_LOADED_YET)).toBeVisible()
	await expect(bottomNav(page)).toBeVisible()
	// Settings is a tab too.
	await tab(page, 'Settings').click()
	await expect(page).toHaveURL('/settings/profile')
	await expect(page.getByText(NOT_LOADED_YET)).toBeVisible()
	await expect(
		page.getByRole('heading', { level: 1, name: 'Settings' }),
	).toBeVisible()
	await expect(bottomNav(page)).toBeVisible()
	expect(navigations).toEqual([])
	expect(failedAssets).toEqual([])

	await tab(page, 'Plan').click()
	await expect(
		page.getByRole('heading', { level: 1, name: 'Plan', exact: true }),
	).toBeVisible()
	await expect(page.getByText(NOT_LOADED_YET)).toHaveCount(0)

	await tab(page, 'Shopping').click()
	await expect(page.getByText(NOT_LOADED_YET)).toBeVisible()

	// Retry while still offline keeps the notice and the app.
	const retry = page.getByRole('button', { name: 'Connect to retry' })
	await expect(retry).toHaveAttribute('aria-disabled', 'true')
	// Playwright waits for aria-disabled buttons; a tap still clicks them.
	await retry.click({ force: true })
	await expect(page.getByText(NOT_LOADED_YET)).toBeVisible()
	await expect(bottomNav(page)).toBeVisible()
	// The tab's title, in the page the app drew around the notice.
	await expect(page.getByRole('heading', { level: 1 })).toBeVisible()

	// Back online, the notice retries by itself.
	await context.setOffline(false)
	await expect(
		page.getByRole('heading', { level: 1, name: /^Shopping/ }),
	).toBeVisible()
	await expect(page.getByText('Lemons')).toBeVisible()
	await expect(page.getByText(NOT_LOADED_YET)).toHaveCount(0)
	expect(navigations).toEqual([])
})

test('a restarted worker serves the page its own cached data offline', async ({
	page,
	context,
	login,
}) => {
	test.setTimeout(60_000)
	const user = await login()
	await seedHousehold(user)
	await takeControl(page)
	await waitForWarmWorker(page)
	await tab(page, 'Shopping').click()
	await expect(page).toHaveURL('/shopping')
	await shoppingViewLink(page, 'Staples').click()
	await expect(page.getByText('Oat milk')).toBeVisible()
	await waitForCachedData(page, '/staples.data')
	await waitForCachedData(page, '/shopping.data')

	// A document load empties the in-memory loader cache, so the next Staples
	// tap must ask the worker. The worker's data cache survives it.
	await page.goto('/shopping')
	await expect(page.getByText('Lemons')).toBeVisible()
	await waitForCachedData(page, '/staples.data')

	// The server's answer would now say Almond milk; only the worker's cache
	// still says Oat milk.
	await prisma.householdIngredient.updateMany({
		where: { householdId: user.householdId, displayName: 'Oat milk' },
		data: { displayName: 'Almond milk', canonicalKey: 'almond milk' },
	})

	const cdp = await context.newCDPSession(page)
	const stopped = new Promise<void>((resolve) => {
		cdp.on('ServiceWorker.workerVersionUpdated', ({ versions }) => {
			if (
				versions.length > 0 &&
				versions.every((version) => version.runningStatus === 'stopped')
			) {
				resolve()
			}
		})
	})
	// Offline first: Chromium applies the emulation to the worker it starts
	// for the next request.
	await context.setOffline(true)
	await cdp.send('ServiceWorker.enable')
	await cdp.send('ServiceWorker.stopAllWorkers')
	await stopped

	const strip = page.getByTestId('shopping-offline-strip')
	await expect(strip).toBeVisible()
	await expect(strip).toHaveText('Offline · changes sync when you reconnect')
	const notice = page
		.locator('[data-sonner-toast]')
		.filter({ hasText: "You're offline" })
	await expect(notice).toHaveCount(0)
	const shoppingNav = page.getByRole('navigation', {
		name: 'Shopping and Staples',
	})
	const shoppingNavBox = await shoppingNav.boundingBox()
	const stripBox = await strip.boundingBox()
	expect(stripBox!.y).toBeGreaterThanOrEqual(
		shoppingNavBox!.y + shoppingNavBox!.height,
	)

	const dataResponse = page.waitForResponse(
		(response) => new URL(response.url()).pathname === '/staples.data',
	)
	await shoppingViewLink(page, 'Staples').click()
	const response = await dataResponse
	expect(response.fromServiceWorker()).toBe(true)
	expect(response.status()).toBe(200)
	await expect(page.getByText('Oat milk')).toBeVisible()
	await expect(page.getByText('Almond milk')).toHaveCount(0)
	await expect(page.getByText(NOT_LOADED_YET)).toHaveCount(0)
	await expect(bottomNav(page)).toBeVisible()

	// On /staples the global offline toast is suppressed in favor of the quiet
	// inline offline strip under Shopping | Staples.
	await expect(notice).toHaveCount(0)
	const staplesStrip = page.getByTestId('staples-offline-strip')
	await expect(staplesStrip).toBeVisible()
	await expect(staplesStrip).toContainText(
		'Offline · restocks sync when you reconnect',
	)
	const staplesNavBox = await shoppingNav.boundingBox()
	const staplesStripBox = await staplesStrip.boundingBox()
	expect(staplesStripBox!.y).toBeGreaterThanOrEqual(
		staplesNavBox!.y + staplesNavBox!.height,
	)
})

test('the Retry button loads the tab once the network is really back', async ({
	page,
	context,
	login,
}) => {
	test.setTimeout(60_000)
	const user = await login()
	await seedHousehold(user)
	await takeControl(page)
	await expect(
		page.getByRole('heading', { level: 1, name: 'Plan', exact: true }),
	).toBeVisible()
	await waitForWarmWorker(page)

	const failedShopping: number[] = []
	page.on('response', (response) => {
		const url = new URL(response.url())
		if (url.pathname === '/shopping.data' && response.status() === 503) {
			failedShopping.push(response.status())
		}
	})

	await context.setOffline(true)
	await tab(page, 'Shopping').click()
	await expect(page.getByText(NOT_LOADED_YET)).toBeVisible()
	expect(failedShopping).toHaveLength(1)

	// The page reports a network while its requests still fail, as when a
	// phone's radio comes up: only the page target goes online, the service
	// worker stays offline. Every automatic attempt fails and the notice stays.
	const cdp = await context.newCDPSession(page)
	await cdp.send('Network.emulateNetworkConditions', {
		offline: false,
		latency: 0,
		downloadThroughput: -1,
		uploadThroughput: -1,
	})
	await expect
		.poll(() => failedShopping.length, { timeout: 10_000 })
		.toBe(1 + 3)
	await expect(page.getByText(NOT_LOADED_YET)).toBeVisible()
	await expect(bottomNav(page)).toBeVisible()
	// The tab's title, in the page the app drew around the notice.
	await expect(page.getByRole('heading', { level: 1 })).toBeVisible()

	await context.setOffline(false)
	const retry = page.getByRole('button', { name: 'Retry', exact: true })
	await expect(retry).not.toHaveAttribute('aria-disabled')
	await retry.click()
	await expect(
		page.getByRole('heading', { level: 1, name: /^Shopping/ }),
	).toBeVisible()
	await expect(page.getByText('Lemons')).toBeVisible()
	expect(failedShopping).toHaveLength(4)
})

test('opening the app offline shows the offline notice and keeps it', async ({
	page,
	login,
}) => {
	await login()
	await page.addInitScript(() => {
		Object.defineProperty(Navigator.prototype, 'onLine', {
			configurable: true,
			get: () => false,
		})
	})
	await page.goto('/plan')
	await waitForHydration(page)
	const notice = page
		.locator('[data-sonner-toast]')
		.filter({ hasText: "You're offline" })
	await expect(notice).toBeVisible()
	// Past the frames after hydration and the notice's entrance.
	await animationsFinished(page)
	await animationsFinished(page)
	await expect(notice).toHaveCount(1)
	expect(await notice.getAttribute('data-removed')).toBe('false')
})
