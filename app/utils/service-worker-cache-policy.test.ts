import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { describe, expect, test, vi } from 'vitest'
import { PLAN_VIEW_ONLY_PARAMS } from './plan-day-param.ts'

const ORIGIN = 'https://quartermaster.test'

type RequestLike = string | Request | { url: string }

function requestUrl(request: RequestLike): string {
	return new URL(typeof request === 'string' ? request : request.url, ORIGIN)
		.href
}

class MemoryCache {
	readonly entries = new Map<string, Response>()

	constructor(
		private readonly name: string,
		private readonly storage: MemoryCacheStorage,
	) {}

	async match(request: RequestLike) {
		return this.entries.get(requestUrl(request))?.clone()
	}

	async put(request: RequestLike, response: Response) {
		if (this.storage.onPut) {
			await this.storage.onPut(this.name, requestUrl(request))
		}
		if (this.storage.rejectWrites) throw new Error('Quota exceeded')
		const url = requestUrl(request)
		this.entries.set(url, response.clone())
		this.storage.puts.push({ cacheName: this.name, url })
	}

	async keys() {
		return [...this.entries].map(([url]) => ({ url }))
	}

	async delete(request: RequestLike) {
		return this.entries.delete(requestUrl(request))
	}
}

class MemoryCacheStorage {
	readonly caches = new Map<string, MemoryCache>()
	readonly puts: Array<{ cacheName: string; url: string }> = []
	rejectOpen = false
	rejectWrites = false
	onOpen?: (name: string) => void | Promise<void>
	onPut?: (name: string, url: string) => void | Promise<void>
	async open(name: string) {
		if (this.onOpen) await this.onOpen(name)
		if (this.rejectOpen) throw new Error('Cache Storage unavailable')
		let cache = this.caches.get(name)
		if (!cache) {
			cache = new MemoryCache(name, this)
			this.caches.set(name, cache)
		}
		return cache
	}

	async keys() {
		return [...this.caches.keys()]
	}

	async delete(name: string) {
		return this.caches.delete(name)
	}

	async seed(cacheName: string, url: string, response: Response) {
		const cache = await this.open(cacheName)
		cache.entries.set(requestUrl(url), response.clone())
	}
}

type FetchRequest = {
	method: string
	mode: string
	url: string
}

function fetchRequest(request: RequestLike): FetchRequest {
	return {
		method: typeof request === 'string' ? 'GET' : (request as Request).method,
		mode: typeof request === 'string' ? 'cors' : (request as Request).mode,
		url: requestUrl(request),
	}
}

type PagePost = (message: unknown, port: MessagePort) => void

/** A page that replies to the worker's session request with `token`. */
function answers(token: unknown): PagePost {
	return (_message, port) => port.postMessage({ token })
}

function routeDataResponse(body: string, status = 200) {
	return new Response(body, {
		status,
		headers: { 'Content-Type': 'text/x-script' },
	})
}

function loadServiceWorker({
	storage = new MemoryCacheStorage(),
	currentAssetPaths = ['/assets/current-build.js'],
	cacheVersion = 'test-build',
	navigationPreloadSupported = false,
	navigationPreloadEnableFails = false,
}: {
	storage?: MemoryCacheStorage
	currentAssetPaths?: string[]
	cacheVersion?: string
	navigationPreloadSupported?: boolean
	navigationPreloadEnableFails?: boolean
} = {}) {
	const swPath = fileURLToPath(new URL('../../public/sw.js', import.meta.url))
	const source = readFileSync(swPath, 'utf8')
		.replace(
			"'__QM_CLIENT_ASSET_PATHS__'",
			currentAssetPaths
				.map((assetPath) => JSON.stringify(assetPath))
				.join(', '),
		)
		.replace("'__QM_CACHE_VERSION__'", JSON.stringify(cacheVersion))

	const listeners: Record<string, (event: any) => void> = {}
	// The page the worker can ask for its session; none by default.
	let pageClient: { id: string; postMessage: PagePost } | null = null
	const sessionRequests: unknown[] = []
	let claimed = false
	let skipWaitingCalls = 0
	let navigationPreloadEnabled = false
	let fetchImplementation = async (_request: FetchRequest): Promise<Response> =>
		new Response('NETWORK')
	const fetchCalls: FetchRequest[] = []
	const runFetch = (request: RequestLike) => {
		const normalized = fetchRequest(request)
		fetchCalls.push(normalized)
		return fetchImplementation(normalized)
	}
	const sandbox: Record<string, any> = {
		self: {
			location: { origin: ORIGIN },
			registration: navigationPreloadSupported
				? {
						navigationPreload: {
							enable: async () => {
								if (navigationPreloadEnableFails) {
									throw new Error('Navigation Preload unavailable')
								}
								navigationPreloadEnabled = true
							},
						},
					}
				: {},
			clients: {
				claim: async () => {
					claimed = true
				},
				get: async (id: string) =>
					pageClient && pageClient.id === id
						? {
								postMessage: (message: unknown, transfer: MessagePort[]) => {
									sessionRequests.push(message)
									pageClient?.postMessage(message, transfer[0]!)
								},
							}
						: undefined,
			},
			skipWaiting: async () => {
				skipWaitingCalls++
			},
			addEventListener: (type: string, listener: (event: any) => void) => {
				listeners[type] = listener
			},
		},
		Response,
		Headers,
		Request,
		URL,
		Set,
		MessageChannel,
		// Forwarded, so vi.useFakeTimers controls the worker's timers too.
		setTimeout: (...args: Parameters<typeof setTimeout>) => setTimeout(...args),
		clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
		caches: storage,
		fetch: runFetch,
	}
	vm.createContext(sandbox)
	vm.runInContext(source, sandbox)

	async function dispatchFetch(
		pathname: string,
		{
			mode = 'cors',
			preloadResponse,
			clientId = '',
		}: {
			mode?: string
			preloadResponse?: Promise<Response | undefined>
			clientId?: string
		} = {},
	) {
		let responsePromise: Promise<Response> | undefined
		const lifetimes: Promise<unknown>[] = []
		listeners.fetch?.({
			request: {
				method: 'GET',
				mode,
				url: new URL(pathname, ORIGIN).href,
			},
			preloadResponse,
			clientId,
			respondWith: (response: Response | Promise<Response>) => {
				responsePromise = Promise.resolve(response)
			},
			waitUntil: (promise: Promise<unknown>) => lifetimes.push(promise),
		})
		if (!responsePromise) return undefined
		const response = await responsePromise
		await Promise.all(lifetimes)
		return response
	}

	/**
	 * Dispatch a fetch without waiting for its lifetime: the response can settle
	 * while a waitUntil (a background cache refresh) is still pending.
	 */
	function startFetch(pathname: string) {
		let responsePromise: Promise<Response> | undefined
		const lifetimes: Promise<unknown>[] = []
		listeners.fetch?.({
			request: {
				method: 'GET',
				mode: 'cors',
				url: new URL(pathname, ORIGIN).href,
			},
			clientId: '',
			respondWith: (response: Response | Promise<Response>) => {
				responsePromise = Promise.resolve(response)
			},
			waitUntil: (promise: Promise<unknown>) => lifetimes.push(promise),
		})
		if (!responsePromise) throw new Error(`${pathname} was not handled`)
		return {
			response: responsePromise,
			settled: async () => {
				await responsePromise
				await Promise.all(lifetimes)
			},
		}
	}

	/** A mutation: the worker sees it but leaves it to the network. */
	function dispatchMutation(pathname: string, method = 'POST') {
		let handled = false
		listeners.fetch?.({
			request: { method, mode: 'cors', url: new URL(pathname, ORIGIN).href },
			clientId: '',
			respondWith: () => {
				handled = true
			},
			waitUntil: () => {},
		})
		if (handled) throw new Error(`${method} ${pathname} was answered`)
	}

	async function dispatchMessage(data: unknown) {
		const lifetimes: Promise<unknown>[] = []
		listeners.message?.({
			data,
			waitUntil: (promise: Promise<unknown>) => lifetimes.push(promise),
		})
		await Promise.all(lifetimes)
	}

	async function dispatchInstall({
		addRoutes,
	}: {
		addRoutes?: (rules: unknown) => Promise<void> | void
	} = {}) {
		const lifetimes: Promise<unknown>[] = []
		listeners.install?.({
			...(addRoutes ? { addRoutes } : {}),
			waitUntil: (promise: Promise<unknown>) => lifetimes.push(promise),
		})
		await Promise.all(lifetimes)
		return { waitUntilCalls: lifetimes.length }
	}

	async function dispatchActivate() {
		const lifetimes: Promise<unknown>[] = []
		listeners.activate?.({
			waitUntil: (promise: Promise<unknown>) => lifetimes.push(promise),
		})
		await Promise.all(lifetimes)
	}

	return {
		storage,
		fetchCalls,
		dispatchActivate,
		dispatchFetch,
		dispatchInstall,
		dispatchMutation,
		startFetch,
		dispatchMessage,
		setFetch: (
			implementation: (request: FetchRequest) => Promise<Response>,
		) => {
			fetchImplementation = implementation
		},
		/** The page that answers the worker's session requests, or none. */
		setPageClient: (id: string, postMessage: PagePost) => {
			pageClient = { id, postMessage }
		},
		sessionRequests,
		wasClaimed: () => claimed,
		skipWaitingCalls: () => skipWaitingCalls,
		wasNavigationPreloadEnabled: () => navigationPreloadEnabled,
	}
}

describe('service-worker lifecycle and public resources', () => {
	test.each([
		{ supported: true, enabled: true },
		{ supported: false, enabled: false },
	])(
		'activation enables Navigation Preload only when support is $supported',
		async ({ supported, enabled }) => {
			const worker = loadServiceWorker({
				navigationPreloadSupported: supported,
			})

			await worker.dispatchActivate()

			expect(worker.wasNavigationPreloadEnabled()).toBe(enabled)
			expect(worker.wasClaimed()).toBe(false)
		},
	)

	test('activation continues when Navigation Preload cannot be enabled', async () => {
		const worker = loadServiceWorker({
			navigationPreloadSupported: true,
			navigationPreloadEnableFails: true,
		})

		await worker.dispatchActivate()

		expect(worker.wasNavigationPreloadEnabled()).toBe(false)
		expect(worker.wasClaimed()).toBe(false)
	})

	test('install leaves the active generation untouched and does not activate early', async () => {
		const storage = new MemoryCacheStorage()
		await storage.seed(
			'qm-static-active-build',
			'/assets/active.js',
			new Response('ACTIVE ASSET'),
		)
		const worker = loadServiceWorker({
			storage,
			cacheVersion: 'next-build',
			currentAssetPaths: ['/assets/app.js', '/assets/lazy.js'],
		})
		worker.setFetch(async ({ url }) => new Response(`asset:${url}`))

		await worker.dispatchInstall()

		expect(worker.skipWaitingCalls()).toBe(0)
		expect(worker.fetchCalls).toEqual([])
		expect(await storage.keys()).toEqual(['qm-static-active-build'])
		expect(
			await (
				await worker.storage.open('qm-static-active-build')
			).match('/assets/active.js'),
		).toBeDefined()
	})

	test('only an explicit update message asks a waiting worker to activate', async () => {
		const worker = loadServiceWorker()

		await worker.dispatchMessage({ type: 'unrelated' })
		expect(worker.skipWaitingCalls()).toBe(0)

		await worker.dispatchMessage({ type: 'qm-activate-update' })
		expect(worker.skipWaitingCalls()).toBe(1)
	})

	test('activation removes obsolete data but retains the active static generation', async () => {
		const storage = new MemoryCacheStorage()
		await storage.seed('qm-pages-v7', '/plan', new Response('PRIVATE DOCUMENT'))
		await storage.seed(
			'qm-data-old-build-user-household',
			'/plan.data',
			new Response('OLD DATA'),
		)
		await storage.seed(
			'qm-data-current-build-user-household',
			'/plan.data',
			new Response('CURRENT GENERATION DATA'),
		)
		await storage.seed(
			'qm-static-v1',
			'/assets/current.js',
			new Response('CURRENT ASSET'),
		)
		await storage.seed(
			'qm-static-v1',
			'/assets/old.js',
			new Response('OLD ASSET'),
		)
		// The fonts are self-hosted under /assets, so a Google Fonts cache left in
		// the browser is reaped like any other stale qm- cache.
		await storage.seed(
			'qm-fonts-v1',
			'https://fonts.gstatic.com/font-0.woff2',
			new Response('FONT 0'),
		)

		const worker = loadServiceWorker({
			storage,
			currentAssetPaths: ['/assets/current.js'],
			cacheVersion: 'current-build',
		})
		await worker.dispatchActivate()

		expect(await storage.keys()).not.toContain('qm-pages-v7')
		expect(await storage.keys()).not.toContain(
			'qm-data-old-build-user-household',
		)
		expect(await storage.keys()).toContain(
			'qm-data-current-build-user-household',
		)
		expect(
			await (await storage.open('qm-static-v1')).match('/assets/current.js'),
		).toBeDefined()
		expect(
			await (await storage.open('qm-static-v1')).match('/assets/old.js'),
		).toBeDefined()
		expect(await storage.keys()).toContain('qm-static-current-build')
		expect(await storage.keys()).not.toContain('qm-fonts-v1')
		expect(worker.wasClaimed()).toBe(false)
	})

	test('N-1 assets remain available after N activates and N-2 is retired', async () => {
		const storage = new MemoryCacheStorage()
		const oldest = loadServiceWorker({
			storage,
			cacheVersion: 'oldest-build',
			currentAssetPaths: ['/assets/oldest.js'],
		})
		oldest.setFetch(async () => new Response('N-2 ASSET'))
		await oldest.dispatchActivate()
		await oldest.dispatchFetch('/assets/oldest.js')

		const previous = loadServiceWorker({
			storage,
			cacheVersion: 'previous-build',
			currentAssetPaths: ['/assets/previous-lazy.js'],
		})
		previous.setFetch(async () => new Response('N-1 LAZY ASSET'))
		await previous.dispatchActivate()
		await previous.dispatchFetch('/assets/previous-lazy.js')

		const worker = loadServiceWorker({
			storage,
			cacheVersion: 'current-build',
			currentAssetPaths: ['/assets/current.js'],
		})
		worker.setFetch(async ({ url }) => new Response(`current:${url}`))

		expect(await storage.keys()).toContain('qm-static-previous-build')
		expect(await storage.keys()).toContain('qm-static-oldest-build')

		await worker.dispatchActivate()

		expect(await storage.keys()).toContain('qm-static-current-build')
		expect(await storage.keys()).toContain('qm-static-previous-build')
		expect(await storage.keys()).not.toContain('qm-static-oldest-build')
		worker.setFetch(async () => {
			throw new TypeError('Old asset no longer exists at the origin')
		})
		const lazyAsset = await worker.dispatchFetch('/assets/previous-lazy.js')
		expect(await lazyAsset?.text()).toBe('N-1 LAZY ASSET')
	})

	test('only exact current-build asset URLs use Cache Storage', async () => {
		const worker = loadServiceWorker({
			currentAssetPaths: ['/assets/current.js'],
		})
		worker.setFetch(async () => new Response('CURRENT ASSET'))

		expect(await worker.dispatchFetch('/assets/current.js')).toBeDefined()
		expect(
			await worker.dispatchFetch('/assets/current.js?v=copy'),
		).toBeUndefined()
		expect(await worker.dispatchFetch('/assets/old.js')).toBeDefined()
		expect(worker.storage.puts).toEqual([
			{
				cacheName: 'qm-static-test-build',
				url: `${ORIGIN}/assets/current.js`,
			},
		])
	})

	test('the manifest uses the network and refreshes its offline fallback', async () => {
		const worker = loadServiceWorker()
		await worker.storage.seed(
			'qm-public-test-build',
			'/site.webmanifest',
			new Response('OLD MANIFEST'),
		)
		worker.setFetch(
			async () =>
				new Response('CURRENT MANIFEST', {
					headers: { 'Content-Type': 'application/manifest+json' },
				}),
		)

		const response = await worker.dispatchFetch('/site.webmanifest')

		expect(await response?.text()).toBe('CURRENT MANIFEST')
		expect(worker.fetchCalls).toHaveLength(1)
		const cached = await (
			await worker.storage.open('qm-public-test-build')
		).match('/site.webmanifest')
		expect(await cached?.text()).toBe('CURRENT MANIFEST')
	})

	test('the manifest uses its current-generation cache on transport failure', async () => {
		const worker = loadServiceWorker()
		await worker.storage.seed(
			'qm-public-test-build',
			'/site.webmanifest',
			new Response('CACHED MANIFEST'),
		)
		worker.setFetch(async () => {
			throw new TypeError('Failed to fetch')
		})

		const response = await worker.dispatchFetch('/site.webmanifest')

		expect(response?.status).toBe(200)
		expect(await response?.text()).toBe('CACHED MANIFEST')
	})

	test('manifest origin errors remain visible and do not replace the fallback', async () => {
		const worker = loadServiceWorker()
		await worker.storage.seed(
			'qm-public-test-build',
			'/site.webmanifest',
			new Response('CACHED MANIFEST'),
		)
		worker.setFetch(async () => new Response('ORIGIN ERROR', { status: 503 }))

		const response = await worker.dispatchFetch('/site.webmanifest')

		expect(response?.status).toBe(503)
		expect(await response?.text()).toBe('ORIGIN ERROR')
		const cached = await (
			await worker.storage.open('qm-public-test-build')
		).match('/site.webmanifest')
		expect(await cached?.text()).toBe('CACHED MANIFEST')
	})

	test('a captive response cannot replace the cached manifest', async () => {
		const worker = loadServiceWorker()
		await worker.storage.seed(
			'qm-public-test-build',
			'/site.webmanifest',
			new Response('CACHED MANIFEST'),
		)
		worker.setFetch(
			async () =>
				new Response('<html>Sign in to this network</html>', {
					headers: { 'Content-Type': 'text/html' },
				}),
		)

		const response = await worker.dispatchFetch('/site.webmanifest')

		expect(response?.status).toBe(200)
		expect(await response?.text()).toContain('Sign in to this network')
		const cached = await (
			await worker.storage.open('qm-public-test-build')
		).match('/site.webmanifest')
		expect(await cached?.text()).toBe('CACHED MANIFEST')
	})

	test('a cache write failure does not fail a fresh manifest response', async () => {
		const worker = loadServiceWorker()
		worker.storage.rejectWrites = true
		worker.setFetch(
			async () =>
				new Response('CURRENT MANIFEST', {
					headers: { 'Content-Type': 'application/manifest+json' },
				}),
		)

		const response = await worker.dispatchFetch('/site.webmanifest')

		expect(response?.status).toBe(200)
		expect(await response?.text()).toBe('CURRENT MANIFEST')
	})

	test('an uncached offline manifest returns a bounded failure', async () => {
		const worker = loadServiceWorker()
		await worker.storage.seed(
			'qm-public-previous-build',
			'/site.webmanifest',
			new Response('PREVIOUS GENERATION MANIFEST'),
		)
		worker.setFetch(async () => {
			throw new TypeError('Failed to fetch')
		})

		const response = await worker.dispatchFetch('/site.webmanifest')

		expect(response?.status).toBe(503)
		expect(await response?.text()).toBe('Offline')
		expect(
			await worker.dispatchFetch('/site.webmanifest?cache-bust=1'),
		).toBeUndefined()
	})
})

describe('warming the current build into the static cache', () => {
	const ASSETS = [
		'/assets/root-a1.js',
		'/assets/shopping-b2.js',
		'/assets/plan-c3.js',
		'/assets/app-d4.css',
	]

	test('after warm, every current .js asset is served from cache offline', async () => {
		const worker = loadServiceWorker({ currentAssetPaths: ASSETS })
		await worker.dispatchActivate()
		worker.setFetch(async ({ url }) => new Response(`asset:${url}`))

		await worker.dispatchMessage({ type: 'qm-warm-assets' })
		worker.setFetch(async () => {
			throw new TypeError('Failed to fetch')
		})

		for (const path of ASSETS.filter((asset) => asset.endsWith('.js'))) {
			const response = await worker.dispatchFetch(path)
			expect(await response?.text()).toBe(`asset:${ORIGIN}${path}`)
		}
	})

	test('warm skips assets that are not JavaScript', async () => {
		const worker = loadServiceWorker({ currentAssetPaths: ASSETS })
		worker.setFetch(async ({ url }) => new Response(`asset:${url}`))

		await worker.dispatchMessage({ type: 'qm-warm-assets' })

		expect(worker.fetchCalls.map(({ url }) => url)).not.toContain(
			`${ORIGIN}/assets/app-d4.css`,
		)
	})

	test('assets the previous generation holds are promoted without a fetch', async () => {
		const storage = new MemoryCacheStorage()
		await storage.seed(
			'qm-static-previous-build',
			'/assets/root-a1.js',
			new Response('N-1 ROOT'),
		)
		await (
			await storage.open('qm-cache-state-v1')
		).put(
			'/__qm-active-static-cache__',
			new Response('qm-static-previous-build'),
		)
		const worker = loadServiceWorker({
			storage,
			cacheVersion: 'current-build',
			currentAssetPaths: ASSETS,
		})
		worker.setFetch(async ({ url }) => new Response(`asset:${url}`))

		await worker.dispatchMessage({ type: 'qm-warm-assets' })

		expect(worker.fetchCalls.map(({ url }) => url)).not.toContain(
			`${ORIGIN}/assets/root-a1.js`,
		)
		const promoted = await (
			await storage.open('qm-static-current-build')
		).match('/assets/root-a1.js')
		expect(await promoted?.text()).toBe('N-1 ROOT')
	})

	test('a failing asset does not stop the others', async () => {
		const worker = loadServiceWorker({ currentAssetPaths: ASSETS })
		worker.setFetch(async ({ url }) => {
			if (url.endsWith('/root-a1.js')) throw new TypeError('Failed to fetch')
			if (url.endsWith('/plan-c3.js')) {
				return new Response('Not found', { status: 404 })
			}
			return new Response(`asset:${url}`)
		})

		await worker.dispatchMessage({ type: 'qm-warm-assets' })

		const cache = await worker.storage.open('qm-static-test-build')
		expect(await cache.match('/assets/shopping-b2.js')).toBeDefined()
		expect(await cache.match('/assets/root-a1.js')).toBeUndefined()
		expect(await cache.match('/assets/plan-c3.js')).toBeUndefined()
	})

	test('a second warm fetches nothing', async () => {
		const worker = loadServiceWorker({ currentAssetPaths: ASSETS })
		worker.setFetch(async ({ url }) => new Response(`asset:${url}`))
		await worker.dispatchMessage({ type: 'qm-warm-assets' })
		const firstRun = worker.fetchCalls.length

		await worker.dispatchMessage({ type: 'qm-warm-assets' })

		expect(firstRun).toBe(3)
		expect(worker.fetchCalls).toHaveLength(firstRun)
	})

	test('activation settles without waiting for the warm, which starts after it', async () => {
		const worker = loadServiceWorker({ currentAssetPaths: ASSETS })
		worker.setFetch(() => new Promise<Response>(() => {}))

		await worker.dispatchActivate()

		expect(
			await (
				await worker.storage.open('qm-cache-state-v1')
			).match('/__qm-active-static-cache__'),
		).toBeDefined()
		await vi.waitFor(() => expect(worker.fetchCalls.length).toBeGreaterThan(0))
	})

	test('a warm requested while another runs fetches each asset once', async () => {
		const worker = loadServiceWorker({ currentAssetPaths: ASSETS })
		let release = () => {}
		const gate = new Promise<void>((resolve) => {
			release = resolve
		})
		worker.setFetch(async ({ url }) => {
			await gate
			return new Response(`asset:${url}`)
		})

		const first = worker.dispatchMessage({ type: 'qm-warm-assets' })
		await vi.waitFor(() => expect(worker.fetchCalls.length).toBeGreaterThan(0))
		const second = worker.dispatchMessage({ type: 'qm-warm-assets' })
		release()
		await Promise.all([first, second])

		expect(worker.fetchCalls.map(({ url }) => url).sort()).toEqual([
			`${ORIGIN}/assets/plan-c3.js`,
			`${ORIGIN}/assets/root-a1.js`,
			`${ORIGIN}/assets/shopping-b2.js`,
		])
	})

	test('a cache write failure during warm is swallowed', async () => {
		const worker = loadServiceWorker({ currentAssetPaths: ASSETS })
		worker.setFetch(async ({ url }) => new Response(`asset:${url}`))
		worker.storage.rejectWrites = true

		await expect(
			worker.dispatchMessage({ type: 'qm-warm-assets' }),
		).resolves.toBeUndefined()
	})
})

describe('document navigation policy', () => {
	test.each([
		'/plan',
		'/settings/profile',
		'/login',
		'/',
		'/assets/current-build.js',
		'/resources/healthcheck',
	])(
		'a preload supplies the only network response for %s',
		async (pathname) => {
			const worker = loadServiceWorker({ navigationPreloadSupported: true })
			const response = await worker.dispatchFetch(pathname, {
				mode: 'navigate',
				preloadResponse: Promise.resolve(new Response('PRELOADED DOCUMENT')),
			})

			expect(await response?.text()).toBe('PRELOADED DOCUMENT')
			expect(worker.fetchCalls).toHaveLength(0)
		},
	)

	test.each([
		{ name: 'absent', preloadResponse: () => undefined },
		{
			name: 'rejected',
			preloadResponse: () =>
				Promise.reject<Response>(new TypeError('Preload failed')),
		},
	])(
		'an $name preload falls back to one ordinary network request',
		async ({ preloadResponse }) => {
			const worker = loadServiceWorker()
			worker.setFetch(async () => new Response('NETWORK DOCUMENT'))

			const response = await worker.dispatchFetch('/plan', {
				mode: 'navigate',
				preloadResponse: preloadResponse(),
			})

			expect(await response?.text()).toBe('NETWORK DOCUMENT')
			expect(worker.fetchCalls).toHaveLength(1)
		},
	)

	test.each([
		{ status: 302, body: '' },
		{ status: 503, body: 'ORIGIN ERROR' },
		{ status: 200, body: '<html>Sign in to this network</html>' },
	])(
		'a preloaded status $status passes through unchanged',
		async ({ status, body }) => {
			const worker = loadServiceWorker({ navigationPreloadSupported: true })
			const preloaded = new Response(body, {
				status,
				headers: { 'Content-Type': 'text/html' },
			})

			const response = await worker.dispatchFetch('/plan', {
				mode: 'navigate',
				preloadResponse: Promise.resolve(preloaded),
			})

			expect(response?.status).toBe(status)
			expect(await response?.text()).toBe(body)
			expect(worker.fetchCalls).toHaveLength(0)
		},
	)

	test('a rejected preload and aborted request use the offline response', async () => {
		const worker = loadServiceWorker({ navigationPreloadSupported: true })
		worker.setFetch(async () => {
			throw new DOMException('The operation was aborted', 'AbortError')
		})

		const response = await worker.dispatchFetch('/settings/profile', {
			mode: 'navigate',
			preloadResponse: Promise.reject(
				new DOMException('Aborted', 'AbortError'),
			),
		})

		expect(response?.status).toBe(503)
		expect(await response?.text()).toContain("You're offline")
		expect(worker.fetchCalls).toHaveLength(1)
	})

	test('online documents always use the network and are never cached', async () => {
		const worker = loadServiceWorker()
		await worker.storage.seed(
			'qm-pages-v7',
			'/plan',
			new Response('PREVIOUS ACCOUNT PRIVATE PLAN'),
		)
		worker.setFetch(async () => new Response('CURRENT DEPLOYMENT'))

		const response = await worker.dispatchFetch('/plan', { mode: 'navigate' })

		expect(await response?.text()).toBe('CURRENT DEPLOYMENT')
		expect(worker.fetchCalls).toHaveLength(1)
		expect(worker.storage.puts).toHaveLength(0)
	})

	test.each(['/plan', '/settings/profile', '/login'])(
		'offline navigation to %s gets the non-personalized HTML response',
		async (pathname) => {
			const worker = loadServiceWorker()
			worker.setFetch(async () => {
				throw new TypeError('Failed to fetch')
			})

			const response = await worker.dispatchFetch(pathname, {
				mode: 'navigate',
			})
			const body = await response?.text()

			expect(response?.status).toBe(503)
			expect(response?.headers.get('Content-Type')).toContain('text/html')
			expect(body).toContain("You're offline")
			expect(body).toContain('#fbfbf8')
			expect(body).toContain('#151513')
			expect(body).not.toContain('PRIVATE')
		},
	)

	test('offline root launch gets the non-personalized offline HTML response', async () => {
		const worker = loadServiceWorker()
		worker.setFetch(async () => {
			throw new TypeError('Failed to fetch')
		})

		const response = await worker.dispatchFetch('/', { mode: 'navigate' })
		const body = await response?.text()

		expect(response?.status).toBe(503)
		expect(response?.headers.get('Content-Type')).toContain('text/html')
		expect(body).toContain("You're offline")
	})
})

describe('session-scoped Route data', () => {
	test.each([
		'/recipes.data',
		'/recipes/recipe-123.data',
		'/plan.data',
		'/shopping.data',
		'/staples.data',
	])(
		'%s is handled while form and edit data routes are not',
		async (pathname) => {
			const worker = loadServiceWorker()
			worker.setFetch(async () => routeDataResponse('CURRENT'))

			expect(await worker.dispatchFetch(pathname)).toBeDefined()
			expect(await worker.dispatchFetch('/recipes/new.data')).toBeUndefined()
			expect(
				await worker.dispatchFetch('/recipes/recipe-123/edit.data'),
			).toBeUndefined()
		},
	)

	// Staples moved from /inventory. That address only redirects now, so the
	// redirect has to reach the page, even with Staples cached under it.
	test('/inventory.data is left to the network', async () => {
		const worker = loadServiceWorker()
		await worker.dispatchMessage({ type: 'qm-data-session', token: 'session' })
		await worker.storage.seed(
			'qm-data-test-build-session',
			'/inventory.data',
			new Response('STAPLES FROM THE OLD ADDRESS'),
		)
		worker.setFetch(async () => routeDataResponse('CURRENT'))

		expect(await worker.dispatchFetch('/inventory.data')).toBeUndefined()
		expect(worker.storage.puts).toEqual([])
	})

	test('with no page to ask, an unknown session is network-only and cannot use an existing cache', async () => {
		const worker = loadServiceWorker({ cacheVersion: 'restart' })
		await worker.storage.seed(
			'qm-data-restart-user-a-household-a',
			'/plan.data',
			new Response('USER A PRIVATE DATA'),
		)
		worker.setFetch(async () => {
			throw new TypeError('Failed to fetch')
		})

		const response = await worker.dispatchFetch('/plan.data')

		expect(response?.status).toBe(503)
		expect(await response?.text()).toBe('Offline')
		expect(worker.storage.puts).toHaveLength(0)
	})

	test('healthy online data wins for both partial and full navigations', async () => {
		const worker = loadServiceWorker()
		await worker.dispatchMessage({
			type: 'qm-data-session',
			token: 'user-household',
		})
		const cacheName = 'qm-data-test-build-user-household'
		await worker.storage.seed(
			cacheName,
			'/plan.data?_routes=routes%2Fplan',
			new Response('STALE PARTIAL'),
		)
		await worker.storage.seed(
			cacheName,
			'/plan.data',
			new Response('STALE FULL'),
		)
		worker.setFetch(async () => routeDataResponse('CURRENT'))

		const partial = await worker.dispatchFetch(
			'/plan.data?_routes=routes%2Fplan',
		)
		const full = await worker.dispatchFetch('/plan.data')

		expect(await partial?.text()).toBe('CURRENT')
		expect(await full?.text()).toBe('CURRENT')
		expect(worker.fetchCalls).toHaveLength(2)
	})

	test.each([
		{ status: 202, body: 'AUTH REDIRECT' },
		{ status: 401, body: 'AUTH EXPIRED' },
		{ status: 500, body: 'ORIGIN ERROR' },
	])(
		'origin status $status passes through instead of cached data',
		async (value) => {
			const worker = loadServiceWorker()
			await worker.dispatchMessage({
				type: 'qm-data-session',
				token: 'session',
			})
			await worker.storage.seed(
				'qm-data-test-build-session',
				'/plan.data',
				new Response('CACHED'),
			)
			worker.setFetch(async () => routeDataResponse(value.body, value.status))

			const response = await worker.dispatchFetch('/plan.data')

			expect(response?.status).toBe(value.status)
			expect(await response?.text()).toBe(value.body)
			expect(worker.storage.puts).toHaveLength(0)
		},
	)

	test('a followed captive-portal response passes through and is not cached', async () => {
		const worker = loadServiceWorker()
		await worker.dispatchMessage({ type: 'qm-data-session', token: 'session' })
		await worker.storage.seed(
			'qm-data-test-build-session',
			'/plan.data',
			new Response('CACHED'),
		)
		const portal = new Response('PORTAL HTML', {
			headers: { 'Content-Type': 'text/html' },
		})
		Object.defineProperty(portal, 'redirected', { value: true })
		worker.setFetch(async () => portal)

		const response = await worker.dispatchFetch('/plan.data')

		expect(await response?.text()).toBe('PORTAL HTML')
		expect(worker.storage.puts).toHaveLength(0)
	})

	test('a direct HTML captive-portal response is never cached as Route data', async () => {
		const worker = loadServiceWorker()
		await worker.dispatchMessage({ type: 'qm-data-session', token: 'session' })
		worker.setFetch(
			async () =>
				new Response('PORTAL HTML', {
					headers: { 'Content-Type': 'text/html' },
				}),
		)

		const response = await worker.dispatchFetch('/plan.data')

		expect(await response?.text()).toBe('PORTAL HTML')
		expect(worker.storage.puts).toHaveLength(0)
	})

	test('a transport failure uses only the current session cache', async () => {
		const worker = loadServiceWorker()
		await worker.dispatchMessage({ type: 'qm-data-session', token: 'session' })
		await worker.storage.seed(
			'qm-data-test-build-session',
			'/plan.data',
			new Response('CURRENT SESSION FALLBACK'),
		)
		worker.setFetch(async () => {
			throw new TypeError('Failed to fetch')
		})

		const cached = await worker.dispatchFetch('/plan.data')
		const miss = await worker.dispatchFetch('/staples.data')

		expect(await cached?.text()).toBe('CURRENT SESSION FALLBACK')
		expect(miss?.status).toBe(503)
	})

	test.each(PLAN_VIEW_ONLY_PARAMS)(
		'offline, a Plan URL with another %s falls back to the cached week',
		async (param) => {
			const worker = loadServiceWorker()
			await worker.dispatchMessage({
				type: 'qm-data-session',
				token: 'session',
			})
			worker.setFetch(async () => routeDataResponse('WEEK'))
			await worker.dispatchFetch(
				`/plan.data?weekStart=2026-10-19&${param}=first&_routes=routes%2Fplan%2Findex`,
			)
			worker.setFetch(async () => {
				throw new TypeError('Failed to fetch')
			})

			const otherDay = await worker.dispatchFetch(
				`/plan.data?weekStart=2026-10-19&${param}=second&_routes=routes%2Fplan%2Findex`,
			)
			const noDay = await worker.dispatchFetch(
				'/plan.data?weekStart=2026-10-19&_routes=routes%2Fplan%2Findex',
			)
			const otherWeek = await worker.dispatchFetch(
				`/plan.data?weekStart=2026-10-26&${param}=first&_routes=routes%2Fplan%2Findex`,
			)

			expect(await otherDay?.text()).toBe('WEEK')
			expect(await noDay?.text()).toBe('WEEK')
			expect(otherWeek?.status).toBe(503)
		},
	)

	test('other Route data keeps exact URLs offline', async () => {
		const worker = loadServiceWorker()
		await worker.dispatchMessage({ type: 'qm-data-session', token: 'session' })
		worker.setFetch(async () => routeDataResponse('RECIPES'))
		await worker.dispatchFetch('/recipes.data?day=first')
		worker.setFetch(async () => {
			throw new TypeError('Failed to fetch')
		})

		const response = await worker.dispatchFetch('/recipes.data?day=second')

		expect(response?.status).toBe(503)
	})

	test('a quota failure cannot replace or fail the network response', async () => {
		const worker = loadServiceWorker()
		await worker.dispatchMessage({ type: 'qm-data-session', token: 'session' })
		worker.storage.rejectWrites = true
		worker.setFetch(async () => routeDataResponse('CURRENT'))

		const response = await worker.dispatchFetch('/plan.data')

		expect(response?.status).toBe(200)
		expect(await response?.text()).toBe('CURRENT')
	})

	test('Cache Storage failure still returns a healthy network response', async () => {
		const worker = loadServiceWorker()
		await worker.dispatchMessage({ type: 'qm-data-session', token: 'session' })
		worker.storage.rejectOpen = true
		worker.setFetch(async () => routeDataResponse('CURRENT'))

		const online = await worker.dispatchFetch('/plan.data')
		expect(online?.status).toBe(200)
		expect(await online?.text()).toBe('CURRENT')

		worker.setFetch(async () => {
			throw new TypeError('Failed to fetch')
		})
		const offline = await worker.dispatchFetch('/plan.data')
		expect(offline?.status).toBe(503)
	})

	test('an in-flight response cannot recreate an invalidated data cache', async () => {
		const worker = loadServiceWorker()
		await worker.dispatchMessage({ type: 'qm-data-session', token: 'session' })
		let resolveNetwork!: (response: Response) => void
		worker.setFetch(
			async () =>
				await new Promise<Response>((resolve) => {
					resolveNetwork = resolve
				}),
		)

		const pending = worker.dispatchFetch('/plan.data')
		await Promise.resolve()
		await worker.dispatchMessage({ type: 'qm-data-invalidate' })
		resolveNetwork(routeDataResponse('PRE-MUTATION DATA'))

		expect(await (await pending)?.text()).toBe('PRE-MUTATION DATA')
		expect(await worker.storage.keys()).not.toContain(
			'qm-data-test-build-session',
		)
	})

	test('a delayed epoch-1 cache write after invalidation neither overwrites nor deletes epoch-2 data', async () => {
		const storage = new MemoryCacheStorage()
		const cacheName = 'qm-data-test-build-session'
		const worker = loadServiceWorker({ storage })
		await worker.dispatchMessage({ type: 'qm-data-session', token: 'session' })

		let resolveOpen!: () => void
		let openStarted!: () => void
		const openGate = new Promise<void>((resolve) => {
			resolveOpen = resolve
		})
		const openEntered = new Promise<void>((resolve) => {
			openStarted = resolve
		})
		let gated = false
		storage.onOpen = async (name) => {
			if (name === cacheName && !gated) {
				gated = true
				openStarted()
				await openGate
			}
		}

		// Epoch 1 resolves and pauses inside caches.open before finishing its write.
		worker.setFetch(async () => routeDataResponse('STALE EPOCH 1'))
		const epoch1 = worker.startFetch('/plan.data')
		expect(await (await epoch1.response).text()).toBe('STALE EPOCH 1')
		await openEntered

		// Invalidation bumps to epoch 2 and queues deletion of the shared cache name.
		const invalidation = worker.dispatchMessage({ type: 'qm-data-invalidate' })

		// Epoch 2 resolves with fresh data and queues its write after invalidation.
		worker.setFetch(async () => routeDataResponse('FRESH EPOCH 2'))
		const epoch2 = worker.startFetch('/plan.data')
		expect(await (await epoch2.response).text()).toBe('FRESH EPOCH 2')

		// Unblock epoch 1's paused write and let everything settle.
		resolveOpen()
		await Promise.all([epoch1.settled(), invalidation, epoch2.settled()])

		const cache = await storage.open(cacheName)
		const cached = await cache.match('/plan.data')
		expect(await cached?.text()).toBe('FRESH EPOCH 2')
	})

	test('a delayed epoch-1 cache put after invalidation cannot overwrite epoch-2 data', async () => {
		const storage = new MemoryCacheStorage()
		const cacheName = 'qm-data-test-build-session'
		const worker = loadServiceWorker({ storage })
		await worker.dispatchMessage({ type: 'qm-data-session', token: 'session' })

		let resolvePut!: () => void
		let putStarted!: () => void
		const putGate = new Promise<void>((resolve) => {
			resolvePut = resolve
		})
		const putEntered = new Promise<void>((resolve) => {
			putStarted = resolve
		})
		let gated = false
		storage.onPut = async (name) => {
			if (name === cacheName && !gated) {
				gated = true
				putStarted()
				await putGate
			}
		}

		worker.setFetch(async () => routeDataResponse('STALE EPOCH 1'))
		const epoch1 = worker.startFetch('/plan.data')
		expect(await (await epoch1.response).text()).toBe('STALE EPOCH 1')
		await putEntered

		const invalidation = worker.dispatchMessage({ type: 'qm-data-invalidate' })

		worker.setFetch(async () => routeDataResponse('FRESH EPOCH 2'))
		const epoch2 = worker.startFetch('/plan.data')
		expect(await (await epoch2.response).text()).toBe('FRESH EPOCH 2')

		resolvePut()
		await Promise.all([epoch1.settled(), invalidation, epoch2.settled()])

		const cache = await storage.open(cacheName)
		const cached = await cache.match('/plan.data')
		expect(await cached?.text()).toBe('FRESH EPOCH 2')
	})

	test('an in-flight failure cannot fall back across a session switch', async () => {
		const worker = loadServiceWorker()
		await worker.dispatchMessage({ type: 'qm-data-session', token: 'user-a' })
		await worker.storage.seed(
			'qm-data-test-build-user-a',
			'/plan.data',
			new Response('USER A DATA'),
		)
		let rejectNetwork!: (error: Error) => void
		worker.setFetch(
			async () =>
				await new Promise<Response>((_resolve, reject) => {
					rejectNetwork = reject
				}),
		)

		const pending = worker.dispatchFetch('/plan.data')
		await Promise.resolve()
		await worker.dispatchMessage({ type: 'qm-data-session', token: 'user-b' })
		rejectNetwork(new TypeError('Failed to fetch'))

		const response = await pending
		expect(response?.status).toBe(503)
		expect(await response?.text()).toBe('Offline')
	})

	test('session changes, logout, and a restarted worker with no page to ask cannot cross namespaces', async () => {
		const storage = new MemoryCacheStorage()
		const firstWorker = loadServiceWorker({
			storage,
			cacheVersion: 'restart',
		})
		await firstWorker.dispatchMessage({
			type: 'qm-data-session',
			token: 'user-a-household-a',
		})
		firstWorker.setFetch(async (request) =>
			request.mode === 'navigate'
				? new Response('USER A PRIVATE DOCUMENT')
				: routeDataResponse('USER A PRIVATE DATA'),
		)
		await firstWorker.dispatchFetch('/plan', { mode: 'navigate' })
		await firstWorker.dispatchFetch('/plan.data')

		expect(storage.puts.map((put) => put.url)).toEqual([`${ORIGIN}/plan.data`])

		const restartedWorker = loadServiceWorker({
			storage,
			cacheVersion: 'restart',
		})
		restartedWorker.setFetch(async () => {
			throw new TypeError('Failed to fetch')
		})

		const unknownDocument = await restartedWorker.dispatchFetch('/plan', {
			mode: 'navigate',
		})
		const unknownData = await restartedWorker.dispatchFetch('/plan.data')
		expect(await unknownDocument?.text()).not.toContain('USER A')
		expect(unknownData?.status).toBe(503)

		await storage.seed(
			'qm-data-legacy-user-c',
			'/plan.data',
			new Response('LEGACY USER DATA'),
		)
		await restartedWorker.dispatchMessage({
			type: 'qm-data-session',
			token: 'user-b-household-b',
		})
		expect(await storage.keys()).not.toContain(
			'qm-data-restart-user-a-household-a',
		)
		expect(await storage.keys()).not.toContain('qm-data-legacy-user-c')
		expect((await restartedWorker.dispatchFetch('/plan.data'))?.status).toBe(
			503,
		)

		restartedWorker.setFetch(async () => routeDataResponse('USER B DATA'))
		await restartedWorker.dispatchFetch('/plan.data')
		expect(await storage.keys()).toContain('qm-data-restart-user-b-household-b')
		await restartedWorker.dispatchMessage({ type: 'qm-data-purge' })
		expect(
			(await storage.keys()).filter((name) => name.startsWith('qm-data-')),
		).toEqual([])
	})
})

// The browser can stop an idle worker while its page stays open. The
// fresh worker has no session, so offline it asks the page that sent the
// request, and serves only the cache that page names.
describe('a restarted worker asks the page for its session', () => {
	const PAGE = 'page-client'

	/** A worker restarted after the user-a session cached /plan.data, offline. */
	async function restartedOffline() {
		const storage = new MemoryCacheStorage()
		await storage.seed(
			'qm-data-restart-user-a',
			'/plan.data',
			routeDataResponse('USER A DATA'),
		)
		const worker = loadServiceWorker({ storage, cacheVersion: 'restart' })
		worker.setFetch(async () => {
			throw new TypeError('Failed to fetch')
		})
		return worker
	}

	test("offline, the page's own session cache answers", async () => {
		const worker = await restartedOffline()
		worker.setPageClient(PAGE, answers('user-a'))

		const response = await worker.dispatchFetch('/plan.data', {
			clientId: PAGE,
		})

		expect(response?.status).toBe(200)
		expect(await response?.text()).toBe('USER A DATA')
		expect(worker.sessionRequests).toEqual([
			{ type: 'qm-data-session-request' },
		])
	})

	test('the adopted session answers from its cache without a second fetch', async () => {
		const worker = await restartedOffline()
		worker.setPageClient(PAGE, answers('user-a'))

		await worker.dispatchFetch('/plan.data', { clientId: PAGE })

		expect(worker.fetchCalls).toHaveLength(1)
	})

	test('after a logout in this worker, a stale page is not asked', async () => {
		const worker = await restartedOffline()
		worker.setPageClient(PAGE, answers('user-a'))
		await worker.dispatchMessage({ type: 'qm-data-purge' })
		await worker.storage.seed(
			'qm-data-restart-user-b',
			'/plan.data',
			routeDataResponse('USER B DATA'),
		)

		const response = await worker.dispatchFetch('/plan.data', {
			clientId: PAGE,
		})

		expect(response?.status).toBe(503)
		expect(worker.sessionRequests).toEqual([])
		expect(await worker.storage.keys()).toContain('qm-data-restart-user-b')
	})

	test('the adopted session keeps caching once the network is back', async () => {
		const worker = await restartedOffline()
		worker.setPageClient(PAGE, answers('user-a'))
		await worker.dispatchFetch('/plan.data', { clientId: PAGE })

		worker.setFetch(async () => routeDataResponse('USER A FRESH'))
		await worker.dispatchFetch('/staples.data', { clientId: PAGE })

		expect(worker.storage.puts).toEqual([
			{ cacheName: 'qm-data-restart-user-a', url: `${ORIGIN}/staples.data` },
		])
		expect(worker.sessionRequests).toHaveLength(1)
	})

	test('a page with no session gets the offline response', async () => {
		const worker = await restartedOffline()
		worker.setPageClient(PAGE, answers(null))

		const response = await worker.dispatchFetch('/plan.data', {
			clientId: PAGE,
		})

		expect(response?.status).toBe(503)
		expect(await response?.text()).toBe('Offline')
		expect(await worker.storage.keys()).toContain('qm-data-restart-user-a')
	})

	test.each([[''], [42], [{ id: 'user-a' }]])(
		'a malformed answer (%j) gets the offline response',
		async (token) => {
			const worker = await restartedOffline()
			worker.setPageClient(PAGE, answers(token))

			const response = await worker.dispatchFetch('/plan.data', {
				clientId: PAGE,
			})

			expect(response?.status).toBe(503)
		},
	)

	test('a page that does not answer in time gets the offline response', async () => {
		vi.useFakeTimers()
		try {
			const worker = await restartedOffline()
			worker.setPageClient(PAGE, () => {})

			const pending = worker.dispatchFetch('/plan.data', { clientId: PAGE })
			await vi.advanceTimersByTimeAsync(499)
			let settled = false
			void pending.then(() => {
				settled = true
			})
			await vi.advanceTimersByTimeAsync(0)
			expect(settled).toBe(false)
			await vi.advanceTimersByTimeAsync(1)
			const response = await pending

			expect(response?.status).toBe(503)
		} finally {
			vi.useRealTimers()
		}
	})

	test("another session's cache is never served, and is reaped", async () => {
		const worker = await restartedOffline()
		worker.setPageClient(PAGE, answers('user-b'))

		const response = await worker.dispatchFetch('/plan.data', {
			clientId: PAGE,
		})

		expect(response?.status).toBe(503)
		expect(await worker.storage.keys()).not.toContain('qm-data-restart-user-a')
	})

	test('a request with no page client gets the offline response', async () => {
		const worker = await restartedOffline()
		worker.setPageClient(PAGE, answers('user-a'))

		const response = await worker.dispatchFetch('/plan.data', {
			clientId: 'some-other-client',
		})

		expect(response?.status).toBe(503)
	})

	test('online, the worker does not ask and does not cache', async () => {
		const worker = await restartedOffline()
		worker.setPageClient(PAGE, answers('user-a'))
		worker.setFetch(async () => routeDataResponse('FRESH'))

		const response = await worker.dispatchFetch('/plan.data', {
			clientId: PAGE,
		})

		expect(await response?.text()).toBe('FRESH')
		expect(worker.sessionRequests).toEqual([])
		expect(worker.storage.puts).toEqual([])
	})

	test('a logout while the worker waits wins over the late answer', async () => {
		const worker = await restartedOffline()
		let reply = () => {}
		worker.setPageClient(PAGE, (_message, port) => {
			reply = () => port.postMessage({ token: 'user-a' })
		})

		const pending = worker.dispatchFetch('/plan.data', { clientId: PAGE })
		await vi.waitFor(() => expect(worker.sessionRequests).toHaveLength(1))
		await worker.dispatchMessage({ type: 'qm-data-purge' })
		reply()
		const response = await pending

		expect(response?.status).toBe(503)
		expect(
			(await worker.storage.keys()).filter((name) =>
				name.startsWith('qm-data-'),
			),
		).toEqual([])
	})
})

describe('a stalled Route data request', () => {
	const SESSION_CACHE = 'qm-data-test-build-session'

	/** A worker in session `session` whose network answers only when told to. */
	async function stalledWorker() {
		const worker = loadServiceWorker()
		await worker.dispatchMessage({ type: 'qm-data-session', token: 'session' })
		let answer!: (response: Response) => void
		worker.setFetch(
			() =>
				new Promise<Response>((resolve) => {
					answer = resolve
				}),
		)
		return { worker, answer: (response: Response) => answer(response) }
	}

	async function cachedText(
		worker: ReturnType<typeof loadServiceWorker>,
		name: string,
	) {
		const cached = await (await worker.storage.open(name)).match('/plan.data')
		return cached ? await cached.text() : null
	}

	function track(promise: Promise<unknown>) {
		const state = { settled: false }
		void promise.then(() => {
			state.settled = true
		})
		return state
	}

	test('a response within the timeout is served and refreshes the cache', async () => {
		vi.useFakeTimers()
		try {
			const { worker, answer } = await stalledWorker()
			await worker.storage.seed(
				SESSION_CACHE,
				'/plan.data',
				routeDataResponse('OLD'),
			)

			const fetch = worker.startFetch('/plan.data')
			await vi.advanceTimersByTimeAsync(3000)
			answer(routeDataResponse('FRESH'))

			expect(await (await fetch.response).text()).toBe('FRESH')
			await fetch.settled()
			expect(await cachedText(worker, SESSION_CACHE)).toBe('FRESH')
		} finally {
			vi.useRealTimers()
		}
	})

	test("after 4 s it answers from this session's cache, and the late response refreshes it", async () => {
		vi.useFakeTimers()
		try {
			const { worker, answer } = await stalledWorker()
			await worker.storage.seed(
				SESSION_CACHE,
				'/plan.data',
				routeDataResponse('OLD'),
			)

			const fetch = worker.startFetch('/plan.data')
			const response = track(fetch.response)
			await vi.advanceTimersByTimeAsync(3999)
			expect(response.settled).toBe(false)
			await vi.advanceTimersByTimeAsync(1)
			expect(response.settled).toBe(true)
			expect(await (await fetch.response).text()).toBe('OLD')

			answer(routeDataResponse('LATE'))
			await fetch.settled()
			expect(await cachedText(worker, SESSION_CACHE)).toBe('LATE')
		} finally {
			vi.useRealTimers()
		}
	})

	test('a late response that is not plain Route data does not replace the cache', async () => {
		vi.useFakeTimers()
		try {
			const { worker, answer } = await stalledWorker()
			await worker.storage.seed(
				SESSION_CACHE,
				'/plan.data',
				routeDataResponse('OLD'),
			)

			const fetch = worker.startFetch('/plan.data')
			await vi.advanceTimersByTimeAsync(4000)
			expect(await (await fetch.response).text()).toBe('OLD')

			answer(routeDataResponse('SINGLE-FETCH REDIRECT', 202))
			await fetch.settled()
			expect(await cachedText(worker, SESSION_CACHE)).toBe('OLD')
		} finally {
			vi.useRealTimers()
		}
	})

	test('with nothing cached it keeps waiting on the network', async () => {
		vi.useFakeTimers()
		try {
			const { worker, answer } = await stalledWorker()

			const fetch = worker.startFetch('/plan.data')
			const response = track(fetch.response)
			await vi.advanceTimersByTimeAsync(30_000)
			expect(response.settled).toBe(false)

			answer(routeDataResponse('SLOW BUT FRESH'))
			expect(await (await fetch.response).text()).toBe('SLOW BUT FRESH')
			await fetch.settled()
			expect(await cachedText(worker, SESSION_CACHE)).toBe('SLOW BUT FRESH')
		} finally {
			vi.useRealTimers()
		}
	})

	test.each([
		{
			change: 'a session switch',
			message: { type: 'qm-data-session', token: 'other' },
		},
		{ change: 'a logout', message: { type: 'qm-data-purge' } },
		{ change: 'an invalidation', message: { type: 'qm-data-invalidate' } },
	])(
		'$change during the stall never answers from the old namespace',
		async ({ message }) => {
			vi.useFakeTimers()
			try {
				const { worker, answer } = await stalledWorker()
				await worker.storage.seed(
					SESSION_CACHE,
					'/plan.data',
					routeDataResponse('OLD'),
				)

				const fetch = worker.startFetch('/plan.data')
				const response = track(fetch.response)
				await vi.advanceTimersByTimeAsync(2000)
				await worker.dispatchMessage(message)
				await vi.advanceTimersByTimeAsync(10_000)
				expect(response.settled).toBe(false)

				answer(routeDataResponse('NETWORK'))
				expect(await (await fetch.response).text()).toBe('NETWORK')
				await fetch.settled()
				// The dispatching namespace is gone and is not recreated.
				expect(await worker.storage.keys()).not.toContain(SESSION_CACHE)
				expect(worker.storage.puts).toEqual([])
			} finally {
				vi.useRealTimers()
			}
		},
	)

	test.each(['POST', 'DELETE'])(
		'after a %s, a stalled request with a cache hit keeps waiting on the network',
		async (method) => {
			vi.useFakeTimers()
			try {
				const { worker, answer } = await stalledWorker()
				await worker.storage.seed(
					SESSION_CACHE,
					'/shopping.data',
					routeDataResponse('BEFORE'),
				)

				worker.dispatchMutation('/shopping', method)
				const fetch = worker.startFetch('/shopping.data')
				const response = track(fetch.response)
				await vi.advanceTimersByTimeAsync(30_000)
				expect(response.settled).toBe(false)

				answer(routeDataResponse('AFTER'))
				expect(await (await fetch.response).text()).toBe('AFTER')
				await fetch.settled()
			} finally {
				vi.useRealTimers()
			}
		},
	)

	test('after a mutation, a transport failure still answers from the cache', async () => {
		const worker = loadServiceWorker()
		await worker.dispatchMessage({ type: 'qm-data-session', token: 'session' })
		await worker.storage.seed(
			SESSION_CACHE,
			'/shopping.data',
			routeDataResponse('CACHED'),
		)
		worker.setFetch(async () => {
			throw new TypeError('Failed to fetch')
		})

		worker.dispatchMutation('/shopping')
		const response = await worker.dispatchFetch('/shopping.data')

		expect(await response?.text()).toBe('CACHED')
	})

	test('a fresh response after the mutation restores the 4 s fallback', async () => {
		vi.useFakeTimers()
		try {
			const { worker, answer } = await stalledWorker()
			worker.dispatchMutation('/shopping')
			const fresh = worker.startFetch('/shopping.data')
			answer(routeDataResponse('AFTER'))
			await fresh.settled()

			const stalled = worker.startFetch('/shopping.data')
			await vi.advanceTimersByTimeAsync(4000)
			expect(await (await stalled.response).text()).toBe('AFTER')
		} finally {
			vi.useRealTimers()
		}
	})

	test('a new data epoch after the mutation restores the 4 s fallback', async () => {
		vi.useFakeTimers()
		try {
			const { worker } = await stalledWorker()
			worker.dispatchMutation('/plan')
			await worker.dispatchMessage({ type: 'qm-data-invalidate' })
			await worker.storage.seed(
				SESSION_CACHE,
				'/plan.data',
				routeDataResponse('REFILLED'),
			)

			const stalled = worker.startFetch('/plan.data')
			await vi.advanceTimersByTimeAsync(4000)
			expect(await (await stalled.response).text()).toBe('REFILLED')
		} finally {
			vi.useRealTimers()
		}
	})

	test('a network failure after the cached answer is swallowed', async () => {
		vi.useFakeTimers()
		try {
			const worker = loadServiceWorker()
			await worker.dispatchMessage({
				type: 'qm-data-session',
				token: 'session',
			})
			await worker.storage.seed(
				SESSION_CACHE,
				'/plan.data',
				routeDataResponse('OLD'),
			)
			let fail!: (error: Error) => void
			worker.setFetch(
				() =>
					new Promise<Response>((_resolve, reject) => {
						fail = reject
					}),
			)

			const fetch = worker.startFetch('/plan.data')
			await vi.advanceTimersByTimeAsync(4000)
			expect(await (await fetch.response).text()).toBe('OLD')

			fail(new TypeError('Failed to fetch'))
			await fetch.settled()
			expect(await cachedText(worker, SESSION_CACHE)).toBe('OLD')
		} finally {
			vi.useRealTimers()
		}
	})

	test('a stall with nothing cached that then fails gets the offline response', async () => {
		vi.useFakeTimers()
		try {
			const worker = loadServiceWorker()
			await worker.dispatchMessage({
				type: 'qm-data-session',
				token: 'session',
			})
			let fail!: (error: Error) => void
			worker.setFetch(
				() =>
					new Promise<Response>((_resolve, reject) => {
						fail = reject
					}),
			)

			const fetch = worker.startFetch('/plan.data')
			await vi.advanceTimersByTimeAsync(10_000)
			fail(new TypeError('Failed to fetch'))
			const response = await fetch.response

			expect(response.status).toBe(503)
			expect(await response.text()).toBe('Offline')
			await fetch.settled()
		} finally {
			vi.useRealTimers()
		}
	})
})

describe('install static routes', () => {
	test('registers network-only static routes for household-events SSE and poll when supported', async () => {
		const worker = loadServiceWorker()
		const addRoutes = vi.fn(async () => {})

		const result = await worker.dispatchInstall({ addRoutes })

		expect(addRoutes).toHaveBeenCalledOnce()
		expect(addRoutes).toHaveBeenCalledWith([
			{
				condition: {
					urlPattern: { pathname: '/resources/household-events' },
				},
				source: 'network',
			},
			{
				condition: {
					urlPattern: { pathname: '/resources/household-events-poll' },
				},
				source: 'network',
			},
		])
		expect(result.waitUntilCalls).toBe(1)
	})

	test('returns cleanly without calling waitUntil when addRoutes is absent', async () => {
		const worker = loadServiceWorker()

		const result = await worker.dispatchInstall()

		expect(result.waitUntilCalls).toBe(0)
	})

	test('does not fail install when addRoutes rejects', async () => {
		const worker = loadServiceWorker()
		const addRoutes = vi.fn(async () => {
			throw new TypeError('Unsupported route condition')
		})

		await expect(worker.dispatchInstall({ addRoutes })).resolves.toEqual({
			waitUntilCalls: 1,
		})
	})
})
