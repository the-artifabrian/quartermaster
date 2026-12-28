import type * as DnsPromises from 'node:dns/promises'
import { http, HttpResponse } from 'msw'
import sharp from 'sharp'
import { server } from '#tests/setup/mocks-setup.ts'
import { RouterContextProvider } from 'react-router'
import { expect, test, vi } from 'vitest'
import { getSessionExpirationDate } from '#app/utils/auth.server.ts'
import { prisma } from '#app/utils/db.server.ts'
import { createUser } from '#tests/db-utils.ts'
import { consoleError } from '#tests/setup/setup-test-env.ts'
import { BASE_URL, getSessionCookieHeader } from '#tests/utils.ts'
import { ACCEPT_ENCODING } from '#app/utils/bounded-body.server.ts'
import {
	MAX_RAW_TEXT_LENGTH,
	MAX_RECIPE_TITLE_LENGTH,
} from '#app/utils/recipe-validation.ts'
import { extractReadableTextFromHtml } from './import-fetch.server.ts'
import { action as importAction, loader as importLoader } from './import.tsx'
import { loader as detailLoader } from './$recipeId.tsx'
import { action as editAction } from './$recipeId_.edit.tsx'
import { loader as fullExport } from '../resources/export-all-data.tsx'
import { loader as recipeExport } from '../resources/export-recipes.tsx'
import { action as restoreAction } from '../settings/profile/import.tsx'
import {
	loader as shareLoader,
	action as shareAction,
} from '../share.$recipeId.tsx'
import '#tests/setup/db-setup.ts'

const posthog = vi.hoisted(() => ({
	captureServerEvent:
		vi.fn<
			(
				userId: string,
				event: string,
				properties?: Record<string, unknown>,
			) => void
		>(),
}))
vi.mock('#app/utils/posthog.server.ts', async (importOriginal) => ({
	...(await importOriginal<object>()),
	captureServerEvent: posthog.captureServerEvent,
}))

/** The `ai_feature_used` properties the last extraction reported. */
function lastExtractionEvent() {
	const call = posthog.captureServerEvent.mock.calls
		.filter(([, event]) => event === 'ai_feature_used')
		.at(-1)
	return call?.[2] as Record<string, unknown> | undefined
}

// URL imports resolve their host once, then connect to the checked address
// and name the host in the Host header. This file's hosts are fictional, so
// they resolve to a public address here, and their pages are mocked there.
vi.mock('node:dns/promises', async (importOriginal) => ({
	...(await importOriginal<typeof DnsPromises>()),
	// One host's nameserver never answers.
	lookup: async (hostname: string) => {
		if (hostname !== 'slow-dns.example.test') {
			return [{ address: '93.184.216.34', family: 4 }]
		}
		slowLookup.started()
		return new Promise(() => {})
	},
}))
const slowLookup = vi.hoisted(() => ({ started: () => {} }))
const CHECKED_ORIGIN = 'https://93.184.216.34'

const chickpeaLine =
	'2 cans chickpeas, drained and rinsed thoroughly under cold running water (reserve the liquid for another recipe; if using dried chickpeas instead, soak them overnight and simmer until completely tender before measuring the equivalent cooked weight)'
const title = 'Chickpea lunch'
const rawText = `Ingredients\n${chickpeaLine}\n1 lemon\nInstructions\nToss the chickpeas with lemon juice and serve.`
const source = `${title}\n\n${rawText}`
async function user() {
	const session = await prisma.session.create({
		data: {
			expirationDate: getSessionExpirationDate(),
			user: {
				create: createUser(),
			},
		},
	})
	const household = await prisma.household.create({
		data: {
			name: 'Disposable capture household',
			members: { create: { userId: session.userId, role: 'owner' } },
		},
	})
	return { ...session, householdId: household.id }
}
async function args(
	session: { id: string } | null,
	path: string,
	fields?: Record<string, string>,
	params: Record<string, string> = {},
) {
	return {
		params: params as { recipeId: string },
		context: new RouterContextProvider(),
		pattern: path,
		url: new URL(`${BASE_URL}${path}`),
		request: new Request(`${BASE_URL}${path}`, {
			headers: session ? { cookie: await getSessionCookieHeader(session) } : {},
			...(fields ? { method: 'POST', body: new URLSearchParams(fields) } : {}),
		}),
	}
}
/** A restore of `exported`, sent as multipart the way the restore form sends it. */
async function restoreArgs(session: { id: string }, exported: unknown) {
	const routeArgs = await args(session, '/settings/profile/import')
	const form = new FormData()
	form.set('importData', JSON.stringify(exported))
	return {
		...routeArgs,
		request: new Request(routeArgs.url, {
			method: 'POST',
			headers: routeArgs.request.headers,
			body: form,
		}),
	}
}
/**
 * Runs one import, which saves at once, and returns the saved Recipe's id and
 * the notice its redirect asks the Recipe page for.
 */
async function importRecipe(
	session: { id: string },
	fields: Record<string, string> = { intent: 'parse-text', rawText: source },
) {
	const response = await importAction(
		await args(session, '/recipes/import', fields),
	)
	expect(response).toBeInstanceOf(Response)
	const location = new URL(
		(response as Response).headers.get('location')!,
		BASE_URL,
	)
	expect(location.pathname).toMatch(/^\/recipes\/[a-z0-9]+$/)
	return {
		id: location.pathname.split('/').at(-1)!,
		notice: location.searchParams,
	}
}
async function recipeCount(householdId: string) {
	return prisma.recipe.count({ where: { householdId } })
}
test('Text import saves at once and retains the long chickpea amount and preparation note through reload and normal editing', async () => {
	const session = await user()
	const { id: recipeId, notice } = await importRecipe(session)
	expect(notice.get('imported')).toBe('text')
	expect(notice.has('shortened')).toBe(false)
	const loaded = await detailLoader(
		await args(session, `/recipes/${recipeId}`, undefined, { recipeId }),
	)
	expect(loaded.recipe.ingredients).toHaveLength(2)
	const chickpea = loaded.recipe.ingredients[0]!
	expect(chickpea).toMatchObject({
		name: 'chickpeas',
		amount: '2',
		unit: 'cans',
	})
	expect(chickpea.notes).toContain('drained and rinsed thoroughly')
	expect(chickpea.notes).toContain('equivalent cooked weight')
	expect(loaded.recipe.ingredients[1]).toMatchObject({
		name: 'lemon',
		amount: '1',
	})
	expect(loaded.recipe.rawText).toBe(source)
	const edited = await editAction(
		await args(
			session,
			`/recipes/${recipeId}/edit`,
			{
				title,
				'ingredients[0].name': chickpea.name,
				'ingredients[0].amount': chickpea.amount!,
				'ingredients[0].unit': chickpea.unit!,
				'ingredients[0].notes': chickpea.notes!,
				'ingredients[1].name': 'lemon',
				'ingredients[1].amount': '1',
				'instructions[0].content':
					'Toss the chickpeas with lemon juice and serve.',
			},
			{ recipeId },
		),
	)
	expect(edited).toBeInstanceOf(Response)
	expect(
		(
			await detailLoader(
				await args(session, `/recipes/${recipeId}`, undefined, { recipeId }),
			)
		).recipe.rawText,
	).toBe(source)
})
test('text source preserves the original title and exact text before normalization', async () => {
	const session = await user()
	const rawText =
		'  Pho (Serves 2)\n\nIngredients\n1 lemon\nInstructions\nKeep “this” exactly.\n'
	await importRecipe(session, { intent: 'parse-text', rawText })
	expect(
		await prisma.recipe.findFirst({
			where: { householdId: session.householdId },
		}),
		// Deterministic parsing produces no cook's notes.
	).toMatchObject({ rawText, yieldAmount: 2, notes: null })
})
test('source survives full household and Recipe-only JSON recovery; older exports still import', async () => {
	const session = await user()
	await importRecipe(session)
	for (const exporter of [fullExport, recipeExport]) {
		const exported = (await (
			await exporter(await args(session, '/resources/export'))
		).json()) as { recipes: Array<{ rawText?: string }> }
		expect(exported.recipes[0]!.rawText).toBe(source)
		const recipient = await user()
		await restoreAction(await restoreArgs(recipient, exported))
		expect(
			await prisma.recipe.findFirst({
				where: { householdId: recipient.householdId },
			}),
		).toMatchObject({ rawText: source })
		delete exported.recipes[0]!.rawText
		const olderRecipient = await user()
		await restoreAction(await restoreArgs(olderRecipient, exported))
		expect(
			await prisma.recipe.findFirst({
				where: { householdId: olderRecipient.householdId },
			}),
		).toMatchObject({ rawText: null })
	}
})
test('anonymous share omits source; authenticated Save to my Recipes copies it into the recipient household', async () => {
	const session = await user()
	const { id: recipeId } = await importRecipe(session)
	const displayed = await shareLoader(
		await args(null, `/share/${recipeId}`, undefined, { recipeId }),
	)
	expect(displayed.recipe).not.toHaveProperty('rawText')
	const recipient = await user()
	await shareAction(
		await args(recipient, `/share/${recipeId}`, {}, { recipeId }),
	)
	expect(
		await prisma.recipe.findFirst({
			where: { householdId: recipient.householdId },
		}),
	).toMatchObject({ rawText: source })
})
test('a failed save writes nothing and says so on the form; trying again saves without extraction', async () => {
	const session = await user()
	// The save writes the Recipe and its classifications in one transaction.
	const failure = vi
		.spyOn(prisma, '$transaction')
		.mockRejectedValueOnce(new Error('Synthetic persistence failure'))
	consoleError.mockImplementation(() => {})
	const failed = await importAction(
		await args(session, '/recipes/import', {
			intent: 'parse-text',
			rawText: source,
		}),
	)
	failure.mockRestore()
	expect(failed).toMatchObject({
		init: { status: 503 },
		data: {
			intent: 'parse-text',
			error: 'Nothing was saved. Try again in a moment.',
			existing: null,
		},
	})
	expect(consoleError).toHaveBeenCalledTimes(1)
	expect(await recipeCount(session.householdId)).toBe(0)
	await importRecipe(session)
	expect(await recipeCount(session.householdId)).toBe(1)
	expect(
		await prisma.usageEvent.count({ where: { userId: session.userId } }),
	).toBe(0)
})

test('an import over the field limits saves, and its redirect names what was shortened', async () => {
	const session = await user()
	const longTitle = 'Lemony chickpea and herb salad '.repeat(5).trim()
	const { id, notice } = await importRecipe(session, {
		intent: 'parse-text',
		rawText: `${longTitle}\nIngredients\n1 lemon\nInstructions\nSqueeze.`,
	})
	expect(notice.get('shortened')).toBe('title')
	const saved = await prisma.recipe.findUniqueOrThrow({ where: { id } })
	expect(saved.title.length).toBeLessThanOrEqual(100)
	expect(saved.title).toMatch(/^Lemony chickpea .*…$/)
	expect(saved.rawText).toContain(longTitle)
})

test('headings stay headings; an import missing its steps saves without them; text with neither ingredients nor steps saves nothing', async () => {
	const session = await user()
	const { id } = await importRecipe(session, {
		intent: 'parse-text',
		rawText:
			'Supper\nIngredients\nFor the dressing:\n1 lemon\nInstructions\nSqueeze.\nIngredients\n2 cans chickpeas\nInstructions\nToss.',
	})
	const supper = await prisma.recipe.findUniqueOrThrow({
		where: { id },
		include: {
			ingredients: { orderBy: { order: 'asc' } },
			instructions: true,
		},
	})
	expect(supper.ingredients).toHaveLength(3)
	expect(supper.ingredients[0]).toMatchObject({
		name: 'Dressing',
		isHeading: true,
		amount: null,
	})
	expect(supper.instructions).toHaveLength(2)

	const { id: lemonId } = await importRecipe(session, {
		intent: 'parse-text',
		rawText: 'Lemon\nIngredients\n1 lemon',
	})
	expect(
		await prisma.recipe.findUniqueOrThrow({
			where: { id: lemonId },
			include: { ingredients: true, instructions: true },
		}),
	).toMatchObject({
		title: 'Lemon',
		ingredients: [expect.objectContaining({ name: 'lemon', amount: '1' })],
		instructions: [],
	})

	const nothing = await importAction(
		await args(session, '/recipes/import', {
			intent: 'parse-text',
			rawText: 'Family notes\nServe with whatever greens are left.',
		}),
	)
	expect(nothing).toMatchObject({
		init: { status: 400 },
		data: { intent: 'parse-text', existing: null },
	})
	expect(await recipeCount(session.householdId)).toBe(2)
})

test('URL import saves the structured Recipe with its source, and a second import of the link opens the saved one without fetching again', async () => {
	const session = await user()
	const url = 'https://recipes.example.test/source'
	const description = 'Bright, quick and good cold the next day. '.repeat(14)
	const original = {
		'@type': 'Recipe',
		name: 'Chickpea lunch (Serves 2)',
		description,
		recipeIngredient: [chickpeaLine, '1 lemon'],
		recipeInstructions: ['Serve.'],
		unusualNote: 'Keep this recoverable.',
	}
	let fetches = 0
	server.use(
		http.get(`${CHECKED_ORIGIN}/source`, () => {
			fetches++
			return HttpResponse.html(
				`<script type="application/ld+json">${JSON.stringify(original)}</script>`,
			)
		}),
	)
	const { id, notice } = await importRecipe(session, { intent: 'fetch', url })
	expect(notice.get('imported')).toBe('url')
	// A description over the limit moved whole into Notes: nothing was cut.
	expect(notice.has('shortened')).toBe(false)
	const saved = await prisma.recipe.findUniqueOrThrow({ where: { id } })
	expect(JSON.parse(saved.rawText!)).toEqual(original)
	expect(saved).toMatchObject({
		title: 'Chickpea lunch',
		sourceUrl: url,
		description: null,
		notes: description.trim(),
	})

	const again = await importAction(
		await args(session, '/recipes/import', { intent: 'fetch', url }),
	)
	expect(again).toMatchObject({
		data: {
			intent: 'fetch',
			error: null,
			existing: { id, title: 'Chickpea lunch' },
		},
	})
	expect(fetches).toBe(1)
	expect(await recipeCount(session.householdId)).toBe(1)

	const blocked = await importAction(
		await args(session, '/recipes/import', {
			intent: 'fetch',
			url: 'http://127.0.0.1/internal',
		}),
	)
	expect(blocked).toMatchObject({
		init: { status: 400 },
		data: { existing: null },
	})
})

test('an import with no ingredients or instructions to read saves nothing, so the link still imports once it has them', async () => {
	const session = await user()
	const url = 'https://recipes.example.test/members-only'
	let recipe: Record<string, unknown> = {
		'@type': 'Recipe',
		name: 'Members-only stew',
		description: 'Subscribe to read this recipe.',
	}
	server.use(
		http.get(`${CHECKED_ORIGIN}/members-only`, () =>
			HttpResponse.html(
				`<script type="application/ld+json">${JSON.stringify(recipe)}</script>`,
			),
		),
	)
	const importUrl = async () =>
		importAction(
			await args(session, '/recipes/import', { intent: 'fetch', url }),
		)
	const nothingToRead = {
		init: { status: 400 },
		data: {
			intent: 'fetch',
			error: expect.stringContaining('no ingredients or steps'),
			existing: null,
		},
	}

	expect(await importUrl()).toMatchObject(nothingToRead)
	// A heading is not something to cook from.
	recipe = { ...recipe, recipeIngredient: ['For the stew:'] }
	expect(await importUrl()).toMatchObject(nothingToRead)
	expect(
		await importAction(
			await args(session, '/recipes/import', {
				intent: 'parse-text',
				rawText: 'Stew\nIngredients\nFor the stew:',
			}),
		),
	).toMatchObject({
		init: { status: 400 },
		data: { intent: 'parse-text', existing: null },
	})
	expect(await recipeCount(session.householdId)).toBe(0)

	recipe = {
		...recipe,
		recipeIngredient: ['For the stew:', '1 kg beef'],
		recipeInstructions: ['Simmer.'],
	}
	const { id } = await importRecipe(session, { intent: 'fetch', url })
	expect(
		await prisma.recipe.findUniqueOrThrow({ where: { id } }),
	).toMatchObject({ title: 'Members-only stew', sourceUrl: url })
})

test('Import names a shared link its Household already has before anything is tapped, and only for that Household', async () => {
	const session = await user()
	const other = await user()
	const url = 'https://recipes.example.test/stew?utm_source=share'
	const saved = await prisma.recipe.create({
		data: {
			title: 'Shared stew',
			sourceUrl: url,
			userId: session.userId,
			householdId: session.householdId,
		},
		select: { id: true, title: true },
	})
	const path = `/recipes/import?url=${encodeURIComponent(url)}`
	expect(await importLoader(await args(session, path))).toMatchObject({
		sharedUrl: url,
		sharedExisting: saved,
	})
	expect(await importLoader(await args(other, path))).toMatchObject({
		sharedUrl: url,
		sharedExisting: null,
	})
})

test('URL extraction refuses a public page that redirects into the private network', async () => {
	const session = await user()
	const internalHits: Array<string> = []
	server.use(
		http.get(`${CHECKED_ORIGIN}/moved`, () =>
			HttpResponse.redirect('http://169.254.169.254/latest/meta-data', 302),
		),
		http.get('http://169.254.169.254/latest/meta-data', ({ request }) => {
			internalHits.push(request.url)
			return HttpResponse.text('secret')
		}),
	)

	const result = await importAction(
		await args(session, '/recipes/import', {
			intent: 'fetch',
			url: 'https://recipes.example.test/moved',
		}),
	)

	expect(result).toMatchObject({
		init: { status: 400 },
		data: { existing: null },
	})
	expect(internalHits).toEqual([])
})

test('URL extraction times out on a page that sends its headers and then stalls', async () => {
	const session = await user()
	let bodyStarted!: () => void
	const started = new Promise<void>((resolve) => (bodyStarted = resolve))
	server.use(
		http.get(
			`${CHECKED_ORIGIN}/stalls`,
			() =>
				new HttpResponse(
					new ReadableStream({
						start(controller) {
							controller.enqueue(new TextEncoder().encode('<html><head>'))
						},
						pull() {
							bodyStarted()
							return new Promise(() => {})
						},
					}),
					{ headers: { 'Content-Type': 'text/html' } },
				),
		),
	)

	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
	try {
		const result = importAction(
			await args(session, '/recipes/import', {
				intent: 'fetch',
				url: 'https://recipes.example.test/stalls',
			}),
		)
		await started
		await vi.advanceTimersByTimeAsync(10_000)

		expect(await result).toMatchObject({
			init: { status: 400 },
			data: {
				existing: null,
				error: 'The site took too long to answer. Try again.',
			},
		})
	} finally {
		vi.useRealTimers()
	}
})

test('URL extraction times out on a page whose nameserver never answers', async () => {
	const session = await user()
	const started = new Promise<void>((resolve) => (slowLookup.started = resolve))
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
	try {
		const result = importAction(
			await args(session, '/recipes/import', {
				intent: 'fetch',
				url: 'https://slow-dns.example.test/soup',
			}),
		)
		await started
		await vi.advanceTimersByTimeAsync(10_000)

		expect(await result).toMatchObject({
			init: { status: 400 },
			data: {
				existing: null,
				error: 'The site took too long to answer. Try again.',
			},
		})
	} finally {
		vi.useRealTimers()
	}
})

test('URL extraction refuses a page that decodes past 5 MB whatever its Content-Length says, and stops reading it', async () => {
	const session = await user()
	const chunk = new Uint8Array(64 * 1024).fill(97)
	let servedBytes = 0
	let pageRequest: Request | undefined
	server.use(
		http.get(`${CHECKED_ORIGIN}/huge`, ({ request }) => {
			pageRequest = request
			return new HttpResponse(
				new ReadableStream({
					pull(controller) {
						if (servedBytes >= 16 * 1024 * 1024) return controller.close()
						servedBytes += chunk.byteLength
						controller.enqueue(chunk)
					},
				}),
				{
					headers: { 'Content-Type': 'text/html', 'Content-Length': '2048' },
				},
			)
		}),
	)

	const result = await importAction(
		await args(session, '/recipes/import', {
			intent: 'fetch',
			url: 'https://recipes.example.test/huge',
		}),
	)

	expect(result).toMatchObject({
		init: { status: 400 },
		data: { existing: null, error: 'This page is too big to import.' },
	})
	expect(servedBytes).toBeLessThan(6 * 1024 * 1024)
	// Bun keeps downloading a cancelled body until its request is aborted.
	expect(pageRequest?.signal.aborted).toBe(true)
})

test('URL extraction aborts a page that answers with an error status instead of leaving its body streaming', async () => {
	const session = await user()
	let pageRequest: Request | undefined
	server.use(
		http.get(`${CHECKED_ORIGIN}/gone`, ({ request }) => {
			pageRequest = request
			return new HttpResponse(
				new ReadableStream({
					pull(controller) {
						controller.enqueue(new Uint8Array(64 * 1024).fill(97))
					},
				}),
				{ status: 404, headers: { 'Content-Type': 'text/html' } },
			)
		}),
	)

	const result = await importAction(
		await args(session, '/recipes/import', {
			intent: 'fetch',
			url: 'https://recipes.example.test/gone',
		}),
	)

	expect(result).toMatchObject({
		init: { status: 400 },
		data: { existing: null, error: 'Couldn’t open that page (error 404)' },
	})
	expect(pageRequest?.signal.aborted).toBe(true)
})

test('URL extraction reports unreadable recipe data as a parse error, not a fetch error', async () => {
	const session = await user()
	server.use(
		http.get(`${CHECKED_ORIGIN}/string-ingredients`, () =>
			HttpResponse.html(
				`<script type="application/ld+json">${JSON.stringify({
					'@type': 'Recipe',
					name: title,
					recipeIngredient: '2 cans chickpeas\n1 lemon',
				})}</script>`,
			),
		),
	)

	const result = await importAction(
		await args(session, '/recipes/import', {
			intent: 'fetch',
			url: 'https://recipes.example.test/string-ingredients',
		}),
	)

	expect(result).toMatchObject({
		init: { status: 400 },
		data: {
			intent: 'fetch',
			existing: null,
			error:
				'The Recipe on this page couldn’t be read. Paste its text instead.',
		},
	})
})

test('URL extraction asks only for the encodings it can decode', async () => {
	const session = await user()
	let acceptEncoding: string | null = null
	server.use(
		http.get(`${CHECKED_ORIGIN}/plain`, ({ request }) => {
			acceptEncoding = request.headers.get('Accept-Encoding')
			return HttpResponse.html('<p>No recipe here.</p>')
		}),
	)

	await importAction(
		await args(session, '/recipes/import', {
			intent: 'fetch',
			url: 'https://recipes.example.test/plain',
		}),
	)

	expect(acceptEncoding).toBe(ACCEPT_ENCODING)
})

test('image extraction saves the extracted structure and its notes with one provider call', async () => {
	const session = await user()
	const oldKey = process.env.ANTHROPIC_API_KEY
	process.env.ANTHROPIC_API_KEY = 'test-key'
	try {
		let calls = 0
		const structure = {
			title: 'Image chickpeas',
			description: null,
			notes: 'Keeps three days in the fridge. Swap in butter beans.',
			activeTime: 5,
			totalTime: 20,
			yieldAmount: 2,
			yieldLabel: 'bowls',
			ingredients: [
				{
					name: 'chickpeas',
					amount: '2',
					unit: 'cans',
					notes: null,
					isHeading: false,
				},
			],
			instructions: [{ content: 'Warm and serve.' }],
			// The response carries a group per dimension. This one suggests nothing, and
			// the household has no values to match anyway.
			metadata: { cuisine: [], season: [], course: [] },
		}
		server.use(
			http.post('https://api.anthropic.com/v1/messages', () => {
				calls++
				return HttpResponse.json({
					content: [{ type: 'text', text: JSON.stringify(structure) }],
				})
			}),
		)
		const body = new FormData()
		body.set('intent', 'extract-image')
		body.set(
			'image',
			new File(
				[
					new Uint8Array(
						await sharp({
							create: {
								width: 10,
								height: 10,
								channels: 3,
								background: '#ffffff',
							},
						})
							.png()
							.toBuffer(),
					),
				],
				'fixture.png',
				{ type: 'image/png' },
			),
		)
		const routeArgs = await args(session, '/recipes/import')
		routeArgs.request = new Request(`${BASE_URL}/recipes/import`, {
			method: 'POST',
			body,
			headers: { cookie: await getSessionCookieHeader(session) },
		})
		const result = await importAction(routeArgs)
		expect(result).toBeInstanceOf(Response)
		expect((result as Response).headers.get('location')).toMatch(
			/\?imported=images&ai=1$/,
		)
		// How long the extraction took, in whole milliseconds, so the model
		// change can be compared in PostHog.
		expect(lastExtractionEvent()).toMatchObject({
			feature: 'recipe_extract',
			source: 'image',
			duration_ms: expect.any(Number),
		})
		expect(Number.isInteger(lastExtractionEvent()!.duration_ms)).toBe(true)
		expect(calls).toBe(1)
		expect(
			await prisma.usageEvent.count({
				where: { userId: session.userId, type: 'recipe_extract_llm_call' },
			}),
		).toBe(1)
		const saved = await prisma.recipe.findFirstOrThrow({
			where: { householdId: session.householdId },
		})
		expect(JSON.parse(saved.rawText!)).toEqual(structure)
		// The cook's notes reach Recipe.notes.
		expect(saved.notes).toBe(structure.notes)
	} finally {
		if (oldKey === undefined) delete process.env.ANTHROPIC_API_KEY
		else process.env.ANTHROPIC_API_KEY = oldKey
	}
})

test('AI suggestions the household can name are saved as the classification; others are dropped, never created', async () => {
	const session = await user()
	const oldKey = process.env.ANTHROPIC_API_KEY
	process.env.ANTHROPIC_API_KEY = 'test-key'
	try {
		await Promise.all(
			[
				{ dimension: 'cuisine', name: 'Italian' },
				{ dimension: 'season', name: 'Summer' },
			].map((value) =>
				prisma.recipeMetadataValue.create({
					data: {
						...value,
						nameKey: value.name.toLowerCase(),
						householdId: session.householdId,
					},
					select: { id: true, name: true },
				}),
			),
		)
		server.use(
			http.post('https://api.anthropic.com/v1/messages', () =>
				HttpResponse.json({
					content: [
						{
							type: 'text',
							text: JSON.stringify({
								title: 'Suggested pasta',
								description: null,
								notes: null,
								activeTime: null,
								totalTime: null,
								yieldAmount: null,
								yieldLabel: null,
								ingredients: [
									{
										name: 'pasta',
										amount: '200',
										unit: 'g',
										notes: null,
										isHeading: false,
									},
								],
								instructions: [{ content: 'Boil the pasta.' }],
								metadata: {
									// One match per dimension the household can name, plus a
									// Course it cannot: that one is dropped, never created.
									cuisine: ['italian'],
									season: ['Summer'],
									course: ['Supper'],
								},
							}),
						},
					],
				}),
			),
		)

		await importRecipe(session, {
			intent: 'extract-text',
			rawText: 'Boil 200g of pasta.',
		})
		expect(lastExtractionEvent()).toMatchObject({
			feature: 'recipe_extract',
			source: 'text',
			duration_ms: expect.any(Number),
		})
		expect(Number.isInteger(lastExtractionEvent()!.duration_ms)).toBe(true)
		expect(
			await prisma.recipeMetadataValue.count({
				where: { householdId: session.householdId },
			}),
		).toBe(2)
		const saved = await prisma.recipe.findFirstOrThrow({
			where: { householdId: session.householdId },
			select: {
				metadataAssignments: { select: { value: { select: { name: true } } } },
			},
		})
		expect(saved.metadataAssignments.map((a) => a.value.name).sort()).toEqual([
			'Italian',
			'Summer',
		])
	} finally {
		if (oldKey === undefined) delete process.env.ANTHROPIC_API_KEY
		else process.env.ANTHROPIC_API_KEY = oldKey
	}
})

test('an AI import with only ingredients saves and leaves the steps to the cook; one with nothing to cook from saves nothing', async () => {
	const session = await user()
	const oldKey = process.env.ANTHROPIC_API_KEY
	process.env.ANTHROPIC_API_KEY = 'test-key'
	const answer = (ingredients: unknown[]) => ({
		title: 'Garlic noodles',
		description: null,
		notes: null,
		activeTime: null,
		totalTime: null,
		yieldAmount: null,
		yieldLabel: null,
		ingredients,
		instructions: [],
		metadata: { cuisine: [], season: [], course: [] },
	})
	const answers = [
		answer([
			{
				name: 'garlic',
				amount: '3',
				unit: 'cloves',
				notes: 'minced',
				isHeading: false,
			},
		]),
		answer([
			{ name: 'Sauce', amount: null, unit: null, notes: null, isHeading: true },
		]),
	]
	try {
		server.use(
			http.post('https://api.anthropic.com/v1/messages', () =>
				HttpResponse.json({
					content: [{ type: 'text', text: JSON.stringify(answers.shift()) }],
				}),
			),
		)
		const { id, notice } = await importRecipe(session, {
			intent: 'extract-text',
			rawText: 'Garlic noodles\n3 cloves garlic, minced\nMethod in the video!',
		})
		expect(notice.get('imported')).toBe('text')
		expect(
			await prisma.recipe.findUniqueOrThrow({
				where: { id },
				include: { ingredients: true, instructions: true },
			}),
		).toMatchObject({
			ingredients: [
				expect.objectContaining({
					name: 'garlic',
					amount: '3',
					unit: 'cloves',
				}),
			],
			instructions: [],
		})

		// A refused answer is logged as a schema failure.
		consoleError.mockImplementation(() => {})
		const nothing = await importAction(
			await args(session, '/recipes/import', {
				intent: 'extract-text',
				rawText: 'Sauce',
			}),
		)
		expect(consoleError).toHaveBeenCalledTimes(1)
		expect(nothing).toMatchObject({
			data: {
				intent: 'extract-text',
				error: expect.stringMatching(/Couldn’t find a Recipe/),
				existing: null,
			},
		})
		expect(await recipeCount(session.householdId)).toBe(1)
	} finally {
		if (oldKey === undefined) delete process.env.ANTHROPIC_API_KEY
		else process.env.ANTHROPIC_API_KEY = oldKey
	}
})

test('an AI import over a limit is shortened at a word and the notice says so, like every other import', async () => {
	const session = await user()
	const oldKey = process.env.ANTHROPIC_API_KEY
	process.env.ANTHROPIC_API_KEY = 'test-key'
	const longTitle = `${'Slow-cooked '.repeat(12)}beans`
	const longDescription = `${'A bowl of beans for a cold evening. '.repeat(20)}Serve hot.`
	try {
		server.use(
			http.post('https://api.anthropic.com/v1/messages', () =>
				HttpResponse.json({
					content: [
						{
							type: 'text',
							text: JSON.stringify({
								title: longTitle,
								description: longDescription,
								notes: null,
								activeTime: null,
								totalTime: null,
								yieldAmount: null,
								yieldLabel: null,
								ingredients: [
									{
										name: 'beans',
										amount: '2',
										unit: 'cans',
										notes: null,
										isHeading: false,
									},
								],
								instructions: [{ content: 'Warm the beans.' }],
								metadata: { cuisine: [], season: [], course: [] },
							}),
						},
					],
				}),
			),
		)
		const { id, notice } = await importRecipe(session, {
			intent: 'extract-text',
			rawText: `${longTitle}\n${longDescription}\n2 cans beans\nWarm the beans.`,
		})
		expect(notice.get('shortened')).toBe('title')
		const saved = await prisma.recipe.findUniqueOrThrow({ where: { id } })
		expect(saved.title).toMatch(/^Slow-cooked( Slow-cooked)+…$/)
		expect(saved.title.length).toBeLessThanOrEqual(MAX_RECIPE_TITLE_LENGTH)
		// A long description moves whole into Notes instead of being cut.
		expect(saved.description).toBeNull()
		expect(saved.notes).toBe(longDescription)
	} finally {
		if (oldKey === undefined) delete process.env.ANTHROPIC_API_KEY
		else process.env.ANTHROPIC_API_KEY = oldKey
	}
})

test("an import needs a signed-in user and saves into that user's household, whatever the form says", async () => {
	const session = await user()
	const other = await user()
	await expect(
		importAction(
			await args(null, '/recipes/import', {
				intent: 'parse-text',
				rawText: source,
			}),
		),
	).rejects.toMatchObject({ status: 302 })
	const { id } = await importRecipe(session, {
		intent: 'parse-text',
		rawText: source,
		userId: other.userId,
		householdId: other.householdId,
	})
	expect(await prisma.recipe.findUnique({ where: { id } })).toMatchObject({
		userId: session.userId,
		householdId: session.householdId,
	})
	expect(await recipeCount(other.householdId)).toBe(0)
})

// --- issue #568: single-action text import & HTML-to-AI fallback ------------

test('extractReadableTextFromHtml strips boilerplate, comments, and scripts while keeping recipe text and bounding length', () => {
	const html = `<!doctype html>
		<!-- top-level comment -->
		<html>
			<head>
				<title>Garlic Pasta</title>
				<style>body { color: red; }</style>
				<script>window.__secret = "skip me";</script>
			</head>
			<body>
				<nav><a href="/">Home</a><a href="/about">About</a></nav>
				<aside>Subscribe to our newsletter!</aside>
				<main>
					<!-- recipe comment -->
					<h1>Garlic Pasta</h1>
					<p>Simple weeknight pasta.</p>
					<ul>
						<li>200 g pasta</li>
						<li>3 cloves garlic</li>
					</ul>
					<p>Boil pasta.<br>Toss with garlic.</p>
					<form><button>Print recipe</button></form>
					<svg><text>svg icon text</text></svg>
					<span aria-hidden="true">decorative</span>
				</main>
				<footer>Copyright 2026</footer>
			</body>
		</html>`

	const extracted = extractReadableTextFromHtml(html)
	expect(extracted).toContain('Garlic Pasta')
	expect(extracted).toContain('200 g pasta')
	expect(extracted).toContain('3 cloves garlic')
	expect(extracted).toContain('Boil pasta.\nToss with garlic.')
	expect(extracted).not.toContain('skip me')
	expect(extracted).not.toContain('color: red')
	expect(extracted).not.toContain('top-level comment')
	expect(extracted).not.toContain('recipe comment')
	expect(extracted).not.toContain('Home')
	expect(extracted).not.toContain('newsletter')
	expect(extracted).not.toContain('Print recipe')
	expect(extracted).not.toContain('svg icon text')
	expect(extracted).not.toContain('decorative')
	expect(extracted).not.toContain('Copyright 2026')

	// Falls back to body when main/article is absent or tiny
	const noMain = extractReadableTextFromHtml(
		'<html><body><main>Hi</main><p>2 eggs</p><p>Scramble them.</p></body></html>',
	)
	expect(noMain).toContain('2 eggs')
	expect(noMain).toContain('Scramble them.')

	// Empty / boilerplate-only HTML gives empty string
	expect(
		extractReadableTextFromHtml(
			'<html><body><!-- comment --><script>x=1</script><nav>Menu</nav><footer>End</footer></body></html>',
		),
	).toBe('')

	// Bounded strictly to MAX_RAW_TEXT_LENGTH
	const huge = `<html><body><main><p>${'word '.repeat(20_000)}</p></main></body></html>`
	expect(extractReadableTextFromHtml(huge).length).toBeLessThanOrEqual(
		MAX_RAW_TEXT_LENGTH,
	)
})

test('non-JSON-LD URL automatically runs AI extraction inside fetch and redirects with ai=1', async () => {
	const session = await user()
	const oldKey = process.env.ANTHROPIC_API_KEY
	process.env.ANTHROPIC_API_KEY = 'test-key'
	try {
		const url = 'https://recipes.example.test/blog-no-jsonld'
		server.use(
			http.get(`${CHECKED_ORIGIN}/blog-no-jsonld`, () =>
				HttpResponse.html(
					`<html><body><nav>Nav</nav><article><h1>Lemon Toast</h1><p>1 slice bread</p><p>1 lemon</p><p>Toast and squeeze.</p></article><footer>Foot</footer></body></html>`,
				),
			),
			http.post('https://api.anthropic.com/v1/messages', () =>
				HttpResponse.json({
					content: [
						{
							type: 'text',
							text: JSON.stringify({
								title: 'Lemon Toast',
								description: null,
								notes: null,
								activeTime: null,
								totalTime: null,
								yieldAmount: null,
								yieldLabel: null,
								ingredients: [
									{
										name: 'bread',
										amount: '1',
										unit: 'slice',
										notes: null,
										isHeading: false,
									},
								],
								instructions: [{ content: 'Toast and squeeze lemon.' }],
								metadata: { cuisine: [], season: [], course: [] },
							}),
						},
					],
				}),
			),
		)

		const { id, notice } = await importRecipe(session, {
			intent: 'fetch',
			url,
			toTry: 'true',
		})
		expect(notice.get('imported')).toBe('url')
		expect(notice.get('ai')).toBe('1')
		const saved = await prisma.recipe.findUniqueOrThrow({ where: { id } })
		expect(saved.title).toBe('Lemon Toast')
		expect(saved.sourceUrl).toBe(url)
		expect(saved.toTry).toBe(true)
		expect(
			await prisma.usageEvent.count({ where: { userId: session.userId } }),
		).toBe(1)
	} finally {
		if (oldKey === undefined) delete process.env.ANTHROPIC_API_KEY
		else process.env.ANTHROPIC_API_KEY = oldKey
	}
})

test('non-JSON-LD URL refunds AI usage and returns plain failure with no aiFallback when AI fails', async () => {
	const session = await user()
	const oldKey = process.env.ANTHROPIC_API_KEY
	process.env.ANTHROPIC_API_KEY = 'test-key'
	consoleError.mockImplementation(() => {})
	try {
		const url = 'https://recipes.example.test/blog-ai-error'
		server.use(
			http.get(`${CHECKED_ORIGIN}/blog-ai-error`, () =>
				HttpResponse.html(
					`<html><body><article><h1>Lemon Toast</h1><p>1 slice bread</p><p>Toast it.</p></article></body></html>`,
				),
			),
			http.post(
				'https://api.anthropic.com/v1/messages',
				() => new HttpResponse(null, { status: 503 }),
			),
		)

		const result = (await importAction(
			await args(session, '/recipes/import', { intent: 'fetch', url }),
		)) as {
			init: { status: number }
			data: {
				intent: string
				error: string
				existing: null
				aiFallback?: unknown
			}
		}

		expect(result.init.status).toBe(422)
		expect(result.data.intent).toBe('fetch')
		expect(result.data.error).toBe('Couldn’t read a Recipe from this page.')
		expect(result.data.aiFallback).toBeUndefined()
		expect(
			await prisma.usageEvent.count({ where: { userId: session.userId } }),
		).toBe(0)
		expect(await recipeCount(session.householdId)).toBe(0)
	} finally {
		if (oldKey === undefined) delete process.env.ANTHROPIC_API_KEY
		else process.env.ANTHROPIC_API_KEY = oldKey
	}
})

test('non-JSON-LD auto-AI preserves 503 save failures instead of masking them as 400', async () => {
	const session = await user()
	const oldKey = process.env.ANTHROPIC_API_KEY
	process.env.ANTHROPIC_API_KEY = 'test-key'
	consoleError.mockImplementation(() => {})
	try {
		const url = 'https://recipes.example.test/blog-db-503'
		server.use(
			http.get(`${CHECKED_ORIGIN}/blog-db-503`, () =>
				HttpResponse.html(
					`<html><body><article><h1>Lemon Toast</h1><p>1 slice bread</p><p>Toast it.</p></article></body></html>`,
				),
			),
			http.post('https://api.anthropic.com/v1/messages', () =>
				HttpResponse.json({
					content: [
						{
							type: 'text',
							text: JSON.stringify({
								title: 'Lemon Toast',
								description: null,
								notes: null,
								activeTime: null,
								totalTime: null,
								yieldAmount: null,
								yieldLabel: null,
								ingredients: [
									{
										name: 'bread',
										amount: '1',
										unit: 'slice',
										notes: null,
										isHeading: false,
									},
								],
								instructions: [{ content: 'Toast it.' }],
								metadata: { cuisine: [], season: [], course: [] },
							}),
						},
					],
				}),
			),
		)
		const originalTransaction = prisma.$transaction.bind(prisma)
		let txCalls = 0
		// Let claimAiUsage's transaction succeed; fail saveImportedRecipe's.
		const failure = vi.spyOn(prisma, '$transaction').mockImplementation(((
			...args: unknown[]
		) => {
			txCalls++
			if (txCalls === 2) {
				return Promise.reject(new Error('Synthetic persistence failure'))
			}
			return (originalTransaction as (...a: unknown[]) => unknown)(...args)
		}) as typeof prisma.$transaction)
		try {
			const result = await importAction(
				await args(session, '/recipes/import', { intent: 'fetch', url }),
			)
			expect(result).toMatchObject({
				init: { status: 503 },
				data: {
					intent: 'fetch',
					error: 'Nothing was saved. Try again in a moment.',
					existing: null,
				},
			})
		} finally {
			failure.mockRestore()
		}
	} finally {
		if (oldKey === undefined) delete process.env.ANTHROPIC_API_KEY
		else process.env.ANTHROPIC_API_KEY = oldKey
	}
})

test('extract-text ignores an invalid non-http(s) sourceUrl', async () => {
	const session = await user()
	const oldKey = process.env.ANTHROPIC_API_KEY
	process.env.ANTHROPIC_API_KEY = 'test-key'
	try {
		server.use(
			http.post('https://api.anthropic.com/v1/messages', () =>
				HttpResponse.json({
					content: [
						{
							type: 'text',
							text: JSON.stringify({
								title: 'Safe Toast',
								description: null,
								notes: null,
								activeTime: null,
								totalTime: null,
								yieldAmount: null,
								yieldLabel: null,
								ingredients: [
									{
										name: 'bread',
										amount: '1',
										unit: 'slice',
										notes: null,
										isHeading: false,
									},
								],
								instructions: [{ content: 'Toast it.' }],
								metadata: { cuisine: [], season: [], course: [] },
							}),
						},
					],
				}),
			),
		)
		const { id } = await importRecipe(session, {
			intent: 'extract-text',
			rawText: 'Safe Toast\n1 slice bread\nToast it.',
			sourceUrl: 'javascript:alert(1)',
		})
		expect(
			(await prisma.recipe.findUniqueOrThrow({ where: { id } })).sourceUrl,
		).toBeNull()
	} finally {
		if (oldKey === undefined) delete process.env.ANTHROPIC_API_KEY
		else process.env.ANTHROPIC_API_KEY = oldKey
	}
})

test('non-JSON-LD URL keeps manual paste message with no aiFallback when AI is unconfigured, at cap, or page has no readable text', async () => {
	const session = await user()
	const url = 'https://recipes.example.test/no-jsonld'
	server.use(
		http.get(`${CHECKED_ORIGIN}/no-jsonld`, () =>
			HttpResponse.html(
				'<html><body><article><h1>Soup</h1><p>1 onion, chop and boil.</p></article></body></html>',
			),
		),
		http.get(`${CHECKED_ORIGIN}/empty-html`, () =>
			HttpResponse.html(
				'<html><body><script>var a=1;</script><nav>Nav</nav></body></html>',
			),
		),
	)

	// 1. Unconfigured
	const oldKey = process.env.ANTHROPIC_API_KEY
	delete process.env.ANTHROPIC_API_KEY
	try {
		const noKey = (await importAction(
			await args(session, '/recipes/import', { intent: 'fetch', url }),
		)) as { data: { error: string; aiFallback?: unknown } }
		expect(noKey.data.error).toBe('Couldn’t read a Recipe from this page.')
		expect(noKey.data.aiFallback).toBeUndefined()

		// 2. Configured, but user at daily cap
		process.env.ANTHROPIC_API_KEY = 'test-key'
		await prisma.usageEvent.createMany({
			data: Array.from({ length: 10 }, () => ({
				type: 'recipe_extract_llm_call',
				userId: session.userId,
			})),
		})
		const atCap = (await importAction(
			await args(session, '/recipes/import', { intent: 'fetch', url }),
		)) as { data: { error: string; aiFallback?: unknown } }
		expect(atCap.data.error).toBe('Couldn’t read a Recipe from this page.')
		expect(atCap.data.aiFallback).toBeUndefined()

		// 3. Configured and within cap, but page has no readable text
		await prisma.usageEvent.deleteMany({ where: { userId: session.userId } })
		const empty = (await importAction(
			await args(session, '/recipes/import', {
				intent: 'fetch',
				url: 'https://recipes.example.test/empty-html',
			}),
		)) as { data: { error: string; aiFallback?: unknown } }
		expect(empty.data.error).toBe('Couldn’t read a Recipe from this page.')
		expect(empty.data.aiFallback).toBeUndefined()
	} finally {
		if (oldKey === undefined) delete process.env.ANTHROPIC_API_KEY
		else process.env.ANTHROPIC_API_KEY = oldKey
	}
})

test('non-JSON-LD URL checks demo AI daily cap before offering fallback', async () => {
	const oldKey = process.env.ANTHROPIC_API_KEY
	process.env.ANTHROPIC_API_KEY = 'test-key'
	try {
		const demoSession = await prisma.session.create({
			data: {
				expirationDate: getSessionExpirationDate(),
				user: {
					create: {
						...createUser(),
						demoExpiresAt: new Date(Date.now() + 3_600_000),
					},
				},
			},
		})
		await prisma.household.create({
			data: {
				name: 'Demo import household',
				members: { create: { userId: demoSession.userId, role: 'owner' } },
			},
		})
		await prisma.demoAiUsage.createMany({
			data: Array.from({ length: 60 }, () => ({
				type: 'recipe_extract_llm_call',
			})),
		})
		server.use(
			http.get(`${CHECKED_ORIGIN}/demo-no-jsonld`, () =>
				HttpResponse.html(
					'<html><body><article><h1>Soup</h1><p>1 onion, chop and boil.</p></article></body></html>',
				),
			),
		)
		const result = (await importAction(
			await args(demoSession, '/recipes/import', {
				intent: 'fetch',
				url: 'https://recipes.example.test/demo-no-jsonld',
			}),
		)) as { data: { error: string; aiFallback?: unknown } }
		expect(result.data.error).toBe('Couldn’t read a Recipe from this page.')
		expect(result.data.aiFallback).toBeUndefined()
	} finally {
		if (oldKey === undefined) delete process.env.ANTHROPIC_API_KEY
		else process.env.ANTHROPIC_API_KEY = oldKey
	}
})

test('import-text validates blank and oversized text before calling AI', async () => {
	const session = await user()
	const oldKey = process.env.ANTHROPIC_API_KEY
	process.env.ANTHROPIC_API_KEY = 'test-key'
	let calls = 0
	server.use(
		http.post('https://api.anthropic.com/v1/messages', () => {
			calls++
			return new HttpResponse(null, { status: 500 })
		}),
	)
	try {
		const blank = await importAction(
			await args(session, '/recipes/import', {
				intent: 'import-text',
				rawText: '   \n\t  ',
			}),
		)
		expect(blank).toMatchObject({
			init: { status: 400 },
			data: {
				intent: 'import-text',
				error: 'Paste the Recipe’s text first.',
			},
		})
		const huge = await importAction(
			await args(session, '/recipes/import', {
				intent: 'import-text',
				rawText: 'a'.repeat(MAX_RAW_TEXT_LENGTH + 1),
			}),
		)
		expect(huge).toMatchObject({
			init: { status: 400 },
			data: {
				intent: 'import-text',
				error: 'That’s too much text. Paste only the Recipe.',
			},
		})
		expect(calls).toBe(0)
		expect(
			await prisma.usageEvent.count({ where: { userId: session.userId } }),
		).toBe(0)
	} finally {
		if (oldKey === undefined) delete process.env.ANTHROPIC_API_KEY
		else process.env.ANTHROPIC_API_KEY = oldKey
	}
})

test('import-text uses AI when configured and within caps', async () => {
	const session = await user()
	const oldKey = process.env.ANTHROPIC_API_KEY
	process.env.ANTHROPIC_API_KEY = 'test-key'
	try {
		server.use(
			http.post('https://api.anthropic.com/v1/messages', () =>
				HttpResponse.json({
					content: [
						{
							type: 'text',
							text: JSON.stringify({
								title: 'AI Chickpea Lunch',
								description: null,
								notes: 'Good cold.',
								activeTime: 5,
								totalTime: null,
								yieldAmount: null,
								yieldLabel: null,
								ingredients: [
									{
										name: 'chickpeas',
										amount: '2',
										unit: 'cans',
										notes: null,
										isHeading: false,
									},
								],
								instructions: [{ content: 'Toss with lemon.' }],
								metadata: { cuisine: [], season: [], course: [] },
							}),
						},
					],
				}),
			),
		)
		const { id, notice } = await importRecipe(session, {
			intent: 'import-text',
			rawText: source,
			toTry: 'true',
		})
		expect(notice.get('imported')).toBe('text')
		expect(notice.get('ai')).toBe('1')
		expect(
			await prisma.recipe.findUniqueOrThrow({ where: { id } }),
		).toMatchObject({
			title: 'AI Chickpea Lunch',
			notes: 'Good cold.',
			toTry: true,
		})
		expect(
			await prisma.usageEvent.count({
				where: { userId: session.userId, type: 'recipe_extract_llm_call' },
			}),
		).toBe(1)
	} finally {
		if (oldKey === undefined) delete process.env.ANTHROPIC_API_KEY
		else process.env.ANTHROPIC_API_KEY = oldKey
	}
})

test('imports default toTry ON when omitted, honor toTry=false and unchecked toTryField=1', async () => {
	const session = await user()
	const { id: defaultId } = await importRecipe(session, {
		intent: 'parse-text',
		rawText: source,
	})
	expect(
		(await prisma.recipe.findUniqueOrThrow({ where: { id: defaultId } })).toTry,
	).toBe(true)

	const { id: explicitFalseId } = await importRecipe(session, {
		intent: 'parse-text',
		rawText: source,
		toTry: 'false',
	})
	expect(
		(await prisma.recipe.findUniqueOrThrow({ where: { id: explicitFalseId } }))
			.toTry,
	).toBe(false)

	const { id: uncheckedId } = await importRecipe(session, {
		intent: 'parse-text',
		rawText: source,
		toTryField: '1',
	})
	expect(
		(await prisma.recipe.findUniqueOrThrow({ where: { id: uncheckedId } }))
			.toTry,
	).toBe(false)
})

test('import-text automatically routes a bare http(s) URL to URL import', async () => {
	const session = await user()
	const url = 'https://recipes.example.test/smart-capture'
	server.use(
		http.get(`${CHECKED_ORIGIN}/smart-capture`, () =>
			HttpResponse.html(
				`<script type="application/ld+json">${JSON.stringify({
					'@type': 'Recipe',
					name: 'Smart Captured Soup',
					recipeIngredient: ['2 carrots'],
					recipeInstructions: ['Simmer.'],
				})}</script>`,
			),
		),
	)
	const { id, notice } = await importRecipe(session, {
		intent: 'import-text',
		rawText: `  ${url}  `,
	})
	expect(notice.get('imported')).toBe('url')
	expect(await prisma.recipe.findUniqueOrThrow({ where: { id } })).toMatchObject(
		{
			title: 'Smart Captured Soup',
			sourceUrl: url,
			toTry: true,
		},
	)
})

test('extract-image ignores oversized rawText sitting in the unified composer', async () => {
	const session = await user()
	const oldKey = process.env.ANTHROPIC_API_KEY
	process.env.ANTHROPIC_API_KEY = 'test-key'
	try {
		server.use(
			http.post('https://api.anthropic.com/v1/messages', () =>
				HttpResponse.json({
					content: [
						{
							type: 'text',
							text: JSON.stringify({
								title: 'Screenshot Soup',
								description: null,
								notes: null,
								activeTime: 5,
								totalTime: 20,
								yieldAmount: 2,
								yieldLabel: 'bowls',
								ingredients: [
									{
										name: 'broth',
										amount: '2',
										unit: 'cups',
										notes: null,
										isHeading: false,
									},
								],
								instructions: [{ content: 'Heat and serve.' }],
								metadata: { cuisine: [], season: [], course: [] },
							}),
						},
					],
				}),
			),
		)
		const body = new FormData()
		body.set('intent', 'extract-image')
		body.set('rawText', 'a'.repeat(MAX_RAW_TEXT_LENGTH + 50))
		body.set(
			'image',
			new File(
				[
					new Uint8Array(
						await sharp({
							create: {
								width: 10,
								height: 10,
								channels: 3,
								background: '#ffffff',
							},
						})
							.png()
							.toBuffer(),
					),
				],
				'shot.png',
				{ type: 'image/png' },
			),
		)
		const routeArgs = await args(session, '/recipes/import')
		routeArgs.request = new Request(`${BASE_URL}/recipes/import`, {
			method: 'POST',
			body,
			headers: { cookie: await getSessionCookieHeader(session) },
		})
		const result = await importAction(routeArgs)
		expect(result).toBeInstanceOf(Response)
		expect((result as Response).headers.get('location')).toMatch(
			/\?imported=images&ai=1$/,
		)
	} finally {
		if (oldKey === undefined) delete process.env.ANTHROPIC_API_KEY
		else process.env.ANTHROPIC_API_KEY = oldKey
	}
})

test('import-text falls back cleanly to local parsing when AI is unconfigured, at cap, or fails', async () => {
	const session = await user()
	const oldKey = process.env.ANTHROPIC_API_KEY

	try {
		// 1. Unconfigured
		delete process.env.ANTHROPIC_API_KEY
		const { id: id1, notice: notice1 } = await importRecipe(session, {
			intent: 'import-text',
			rawText: source,
		})
		expect(notice1.get('ai')).toBeNull()
		expect(
			(await prisma.recipe.findUniqueOrThrow({ where: { id: id1 } })).title,
		).toBe(title)
		expect(
			await prisma.usageEvent.count({ where: { userId: session.userId } }),
		).toBe(0)

		// 2. Configured, provider returns 503 -> refunds slot and falls back
		process.env.ANTHROPIC_API_KEY = 'test-key'
		consoleError.mockImplementation(() => {})
		server.use(
			http.post(
				'https://api.anthropic.com/v1/messages',
				() => new HttpResponse(null, { status: 503 }),
			),
		)
		const { id: id2 } = await importRecipe(session, {
			intent: 'import-text',
			rawText: source,
		})
		expect(
			(await prisma.recipe.findUniqueOrThrow({ where: { id: id2 } })).title,
		).toBe(title)
		expect(
			await prisma.usageEvent.count({ where: { userId: session.userId } }),
		).toBe(0)

		// 3. Configured, user at cap -> skips AI call and falls back
		let calls = 0
		server.use(
			http.post('https://api.anthropic.com/v1/messages', () => {
				calls++
				return new HttpResponse(null, { status: 500 })
			}),
		)
		await prisma.usageEvent.createMany({
			data: Array.from({ length: 10 }, () => ({
				type: 'recipe_extract_llm_call',
				userId: session.userId,
			})),
		})
		const { id: id3 } = await importRecipe(session, {
			intent: 'import-text',
			rawText: source,
		})
		expect(
			(await prisma.recipe.findUniqueOrThrow({ where: { id: id3 } })).title,
		).toBe(title)
		expect(calls).toBe(0)

		// 4. Configured, AI returns non-recipe schema failure and local parser also finds nothing -> 400
		await prisma.usageEvent.deleteMany({ where: { userId: session.userId } })
		server.use(
			http.post('https://api.anthropic.com/v1/messages', () =>
				HttpResponse.json({
					content: [
						{
							type: 'text',
							text: JSON.stringify({ error: 'no_recipe_found' }),
						},
					],
				}),
			),
		)
		const nothing = await importAction(
			await args(session, '/recipes/import', {
				intent: 'import-text',
				rawText: 'Family notes\nServe with whatever greens are left.',
			}),
		)
		expect(nothing).toMatchObject({
			init: { status: 400 },
			data: { intent: 'import-text', existing: null },
		})
		expect(await recipeCount(session.householdId)).toBe(3)
	} finally {
		if (oldKey === undefined) delete process.env.ANTHROPIC_API_KEY
		else process.env.ANTHROPIC_API_KEY = oldKey
	}
})

test('import-text falls back cleanly on AI timeout and on demo daily cap', async () => {
	const oldKey = process.env.ANTHROPIC_API_KEY
	process.env.ANTHROPIC_API_KEY = 'test-key'
	try {
		// 1. Timeout -> falls back to local parser and keeps the Recipe saved.
		const session = await user()
		consoleError.mockImplementation(() => {})
		const timeoutSpy = vi
			.spyOn(AbortSignal, 'timeout')
			.mockImplementation(() =>
				AbortSignal.abort(new DOMException('timed out', 'TimeoutError')),
			)
		try {
			const { id } = await importRecipe(session, {
				intent: 'import-text',
				rawText: source,
			})
			expect(
				(await prisma.recipe.findUniqueOrThrow({ where: { id } })).title,
			).toBe(title)
		} finally {
			timeoutSpy.mockRestore()
		}

		// 2. Demo daily cap -> skips AI call and falls back cleanly.
		const demoSession = await prisma.session.create({
			data: {
				expirationDate: getSessionExpirationDate(),
				user: {
					create: {
						...createUser(),
						demoExpiresAt: new Date(Date.now() + 3_600_000),
					},
				},
			},
		})
		await prisma.household.create({
			data: {
				name: 'Demo fallback household',
				members: { create: { userId: demoSession.userId, role: 'owner' } },
			},
		})
		await prisma.demoAiUsage.createMany({
			data: Array.from({ length: 60 }, () => ({
				type: 'recipe_extract_llm_call',
			})),
		})
		let calls = 0
		server.use(
			http.post('https://api.anthropic.com/v1/messages', () => {
				calls++
				return new HttpResponse(null, { status: 500 })
			}),
		)
		const { id: demoRecipeId } = await importRecipe(demoSession, {
			intent: 'import-text',
			rawText: source,
		})
		expect(
			(await prisma.recipe.findUniqueOrThrow({ where: { id: demoRecipeId } }))
				.title,
		).toBe(title)
		expect(calls).toBe(0)
	} finally {
		if (oldKey === undefined) delete process.env.ANTHROPIC_API_KEY
		else process.env.ANTHROPIC_API_KEY = oldKey
	}
})

test('CRLF text at the length limit passes after normalization across text import paths', async () => {
	const session = await user()
	const oldKey = process.env.ANTHROPIC_API_KEY
	delete process.env.ANTHROPIC_API_KEY
	try {
		const header = 'CRLF Soup\nIngredients\n1 onion\nInstructions\nBoil.\n'
		const fillerLines = MAX_RAW_TEXT_LENGTH - header.length
		const normalized = header + 'a\n'.repeat(Math.floor(fillerLines / 2))
		const crlf = normalized.replace(/\n/g, '\r\n')
		expect(normalized.length).toBeLessThanOrEqual(MAX_RAW_TEXT_LENGTH)
		expect(crlf.length).toBeGreaterThan(MAX_RAW_TEXT_LENGTH)

		const { id } = await importRecipe(session, {
			intent: 'import-text',
			rawText: crlf,
		})
		const saved = await prisma.recipe.findUniqueOrThrow({ where: { id } })
		expect(saved.title).toBe('CRLF Soup')
		expect(saved.rawText).toBe(normalized)
	} finally {
		if (oldKey === undefined) delete process.env.ANTHROPIC_API_KEY
		else process.env.ANTHROPIC_API_KEY = oldKey
	}
})

test('duplicate sourceUrl returns alreadyImported without spending an AI slot or calling AI', async () => {
	const session = await user()
	const oldKey = process.env.ANTHROPIC_API_KEY
	process.env.ANTHROPIC_API_KEY = 'test-key'
	try {
		const url = 'https://recipes.example.test/already-saved'
		const existing = await prisma.recipe.create({
			data: {
				title: 'Saved Pasta',
				sourceUrl: url,
				userId: session.userId,
				householdId: session.householdId,
			},
			select: { id: true, title: true },
		})
		let calls = 0
		server.use(
			http.post('https://api.anthropic.com/v1/messages', () => {
				calls++
				return new HttpResponse(null, { status: 500 })
			}),
		)

		for (const intent of ['extract-url-text', 'import-text'] as const) {
			const res = await importAction(
				await args(session, '/recipes/import', {
					intent,
					rawText: 'Saved Pasta\n200 g pasta\nBoil.',
					sourceUrl: url,
				}),
			)
			expect(res).toMatchObject({
				data: { intent, error: null, existing },
			})
		}
		expect(calls).toBe(0)
		expect(
			await prisma.usageEvent.count({ where: { userId: session.userId } }),
		).toBe(0)
	} finally {
		if (oldKey === undefined) delete process.env.ANTHROPIC_API_KEY
		else process.env.ANTHROPIC_API_KEY = oldKey
	}
})

test('extract-url-text rejects non-http(s) sourceUrl schemes (ftp://, data:) and keeps failures on extract-url-text', async () => {
	const session = await user()
	const oldKey = process.env.ANTHROPIC_API_KEY
	process.env.ANTHROPIC_API_KEY = 'test-key'
	try {
		server.use(
			http.post('https://api.anthropic.com/v1/messages', () =>
				HttpResponse.json({
					content: [
						{
							type: 'text',
							text: JSON.stringify({
								title: 'Scheme Check Toast',
								description: null,
								notes: null,
								activeTime: null,
								totalTime: null,
								yieldAmount: null,
								yieldLabel: null,
								ingredients: [
									{
										name: 'bread',
										amount: '1',
										unit: 'slice',
										notes: null,
										isHeading: false,
									},
								],
								instructions: [{ content: 'Toast it.' }],
								metadata: { cuisine: [], season: [], course: [] },
							}),
						},
					],
				}),
			),
		)

		for (const badScheme of [
			'ftp://example.com/recipe',
			'data:text/plain,hi',
		]) {
			const { id, notice } = await importRecipe(session, {
				intent: 'extract-url-text',
				rawText: 'Scheme Check Toast\n1 slice bread\nToast it.',
				sourceUrl: badScheme,
			})
			expect(notice.get('imported')).toBe('url')
			expect(
				(await prisma.recipe.findUniqueOrThrow({ where: { id } })).sourceUrl,
			).toBeNull()
		}

		// Failure stays on extract-url-text (so UI keeps it visible on From link tab).
		consoleError.mockImplementation(() => {})
		server.use(
			http.post('https://api.anthropic.com/v1/messages', () =>
				HttpResponse.json({
					content: [
						{
							type: 'text',
							text: JSON.stringify({ error: 'no_recipe_found' }),
						},
					],
				}),
			),
		)
		const failed = await importAction(
			await args(session, '/recipes/import', {
				intent: 'extract-url-text',
				rawText: 'Just a blog intro.',
				sourceUrl: 'https://recipes.example.test/no-recipe',
			}),
		)
		expect(failed).toMatchObject({
			init: { status: 422 },
			data: { intent: 'extract-url-text', existing: null },
		})
	} finally {
		if (oldKey === undefined) delete process.env.ANTHROPIC_API_KEY
		else process.env.ANTHROPIC_API_KEY = oldKey
	}
})

test('extractReadableTextFromHtml never splits a UTF-16 surrogate pair at MAX_RAW_TEXT_LENGTH', () => {
	const prefix = 'a'.repeat(MAX_RAW_TEXT_LENGTH - 1)
	const html = `<html><body><main><p>${prefix}🍲tail</p></main></body></html>`
	const extracted = extractReadableTextFromHtml(html)
	expect(extracted.length).toBe(MAX_RAW_TEXT_LENGTH - 1)
	const lastCode = extracted.charCodeAt(extracted.length - 1)
	expect(lastCode < 0xd800 || lastCode > 0xdbff).toBe(true)
})
