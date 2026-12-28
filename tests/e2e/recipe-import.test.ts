import { prisma } from '#app/utils/db.server.ts'
import { E2E_NO_JSONLD_URL } from '#tests/mocks/recipe-pages.ts'
import { E2E_UNREADABLE_MARKER } from '#tests/mocks/anthropic.ts'
import { expect, hydrated, test } from '#tests/playwright-utils.ts'

const original = `Chickpea lunch
Ingredients
2 cans chickpeas, drained and rinsed thoroughly under cold running water (reserve the liquid for another recipe; if using dried chickpeas instead, soak them overnight and simmer until completely tender before measuring the equivalent cooked weight)
1 lemon
Instructions
Toss the chickpeas with lemon juice and serve.`

// The notice's params leave the address as soon as the Recipe opens.
const savedRecipeUrl = /\/recipes\/(?!import)[a-z0-9]+$/
const aiNoticeName = 'Imported with AI. Give it a quick check.'

test('pasted text saves at once and opens with a notice; Undo deletes it and returns to Import', async ({
	page,
	login,
}) => {
	const user = await login()
	const older = await prisma.recipe.create({
		data: {
			title: 'Chickpea lunch',
			userId: user.id,
			householdId: user.householdId,
		},
		select: { id: true },
	})
	await page.setViewportSize({ width: 390, height: 844 })
	await page.goto('/recipes')
	await page.goto('/recipes/import')
	await page.getByLabel('Link or Recipe text', { exact: true }).fill(original)
	await page.getByRole('button', { name: 'Import', exact: true }).click()

	await expect(page).toHaveURL(savedRecipeUrl)
	await expect(
		page.getByRole('heading', { name: 'Chickpea lunch', level: 1 }),
	).toBeVisible()
	const notice = page.getByRole('region', { name: aiNoticeName })
	await expect(notice).toContainText('From your text')
	await expect(notice).not.toContainText('couldn’t find')
	await expect(notice.getByRole('link', { name: 'Open it' })).toHaveAttribute(
		'href',
		`/recipes/${older.id}`,
	)
	const recipes = await prisma.recipe.findMany({
		where: { userId: user.id, id: { not: older.id } },
		include: { ingredients: { orderBy: { order: 'asc' } }, instructions: true },
	})
	expect(recipes).toHaveLength(1)
	expect(recipes[0]).toMatchObject({
		rawText: original,
		toTry: true,
		ingredients: [
			expect.objectContaining({ amount: '2', unit: 'cans', name: 'chickpeas' }),
			expect.objectContaining({ amount: '1', name: 'lemon' }),
		],
		instructions: [
			expect.objectContaining({
				content: 'Toss the chickpeas with lemon juice and serve.',
			}),
		],
	})

	await notice.getByRole('button', { name: 'Undo', exact: true }).click()
	await expect(page).toHaveURL(/\/recipes\/import$/)
	await expect(page.getByText('Removed Chickpea lunch')).toBeVisible()
	expect(
		await prisma.recipe.findMany({
			where: { userId: user.id },
			select: { id: true },
		}),
	).toEqual([{ id: older.id }])
})

test('the notice shows once: not on the Recipe it links to, after Back, or on a reload; Back skips the import', async ({
	page,
	login,
}) => {
	const user = await login()
	const older = await prisma.recipe.create({
		data: {
			title: 'Chickpea lunch',
			userId: user.id,
			householdId: user.householdId,
		},
		select: { id: true },
	})
	await page.goto('/recipes')
	await page.goto('/recipes/import')
	await page.getByLabel('Link or Recipe text', { exact: true }).fill(original)
	await page.getByRole('button', { name: 'Import', exact: true }).click()
	const notice = page.getByRole('region', { name: aiNoticeName })
	await expect(notice).toBeVisible()
	const saved = await prisma.recipe.findFirstOrThrow({
		where: { userId: user.id, id: { not: older.id } },
		select: { id: true },
	})
	await expect(page).toHaveURL(`/recipes/${saved.id}`)

	// Same title, so only the address tells the two Recipes apart.
	await notice.getByRole('link', { name: 'Open it' }).click()
	await expect(page).toHaveURL(`/recipes/${older.id}`)
	await expect(
		page.getByRole('heading', { name: 'Chickpea lunch', level: 1 }),
	).toBeVisible()
	await expect(notice).toHaveCount(0)
	await page.goBack()
	await expect(page).toHaveURL(`/recipes/${saved.id}`)
	await expect(
		page.getByRole('heading', { name: 'Chickpea lunch', level: 1 }),
	).toBeVisible()
	await expect(notice).toHaveCount(0)

	await page.reload()
	await expect(
		page.getByRole('heading', { name: 'Chickpea lunch', level: 1 }),
	).toBeVisible()
	await expect(notice).toHaveCount(0)

	// The import replaced its own history entry: Back skips the form.
	await page.goBack()
	await expect(page).toHaveURL(/\/recipes$/)
	await page.goForward()
	await expect(page).toHaveURL(`/recipes/${saved.id}`)
	await expect(
		page.getByRole('heading', { name: 'Chickpea lunch', level: 1 }),
	).toBeVisible()
	await expect(notice).toHaveCount(0)
})

test('an import missing its steps saves, says so, and Edit adds them; the notice can be dismissed', async ({
	page,
	login,
}) => {
	const user = await login()
	await page.goto('/recipes/import')
	await page
		.getByLabel('Link or Recipe text', { exact: true })
		.fill('Lemon\nIngredients\n1 lemon')
	await page.getByRole('button', { name: 'Import', exact: true }).click()

	await expect(page).toHaveURL(savedRecipeUrl)
	const notice = page.getByRole('region', { name: aiNoticeName })
	await expect(notice).toContainText(
		'We couldn’t find the instructions. Add them with Edit.',
	)
	await notice.getByRole('link', { name: 'Edit', exact: true }).click()
	await expect(page).toHaveURL(/\/recipes\/[a-z0-9]+\/edit$/)
	await page.getByPlaceholder('Step 1').fill('Squeeze the lemon.')
	await page.getByRole('button', { name: 'Save', exact: true }).click()
	await expect(page).toHaveURL(/\/recipes\/(?!import)[a-z0-9]+$/)
	await expect(notice).toHaveCount(0)
	await expect(page.getByText('Squeeze the lemon.')).toBeVisible()
	expect(
		await prisma.recipe.findFirst({
			where: { userId: user.id },
			include: { instructions: true },
		}),
	).toMatchObject({
		title: 'Lemon',
		instructions: [expect.objectContaining({ content: 'Squeeze the lemon.' })],
	})

	await page.goto('/recipes/import')
	await page
		.getByLabel('Link or Recipe text', { exact: true })
		.fill('Toast\nIngredients\n1 slice bread')
	await page.getByRole('button', { name: 'Import', exact: true }).click()
	await expect(page).toHaveURL(savedRecipeUrl)
	await expect(notice).toContainText('We couldn’t find the instructions.')
	await notice.getByRole('button', { name: 'Dismiss' }).click()
	await expect(notice).toHaveCount(0)
	await page.reload()
	await expect(
		page.getByRole('heading', { name: 'Toast', level: 1 }),
	).toBeVisible()
	await expect(notice).toHaveCount(0)
})

test('a clean import just opens the Recipe: no notice, one saved haptic', async ({
	page,
	login,
}) => {
	// The iOS app's haptic handler, recording what the page posts to it.
	await page.addInitScript(() => {
		const messages: string[] = []
		Object.assign(window, {
			__haptics: messages,
			webkit: {
				messageHandlers: {
					haptic: { postMessage: (kind: string) => messages.push(kind) },
				},
			},
		})
	})
	const user = await login()
	// Exhaust AI quota so this exercises the clean deterministic parser path.
	await prisma.usageEvent.createMany({
		data: Array.from({ length: 10 }, () => ({
			type: 'recipe_extract_llm_call',
			userId: user.id,
		})),
	})
	await page.goto('/recipes/import')
	await page
		.getByLabel('Link or Recipe text', { exact: true })
		.fill('Toast\nIngredients\n1 slice bread\nInstructions\nToast it.')
	await page.getByRole('button', { name: 'Import', exact: true }).click()

	await expect(page).toHaveURL(savedRecipeUrl)
	await expect(
		page.getByRole('heading', { name: 'Toast', level: 1 }),
	).toBeVisible()
	await expect(
		page.getByRole('region', { name: 'Saved to your Recipes' }),
	).toHaveCount(0)
	await expect(page.getByRole('region', { name: aiNoticeName })).toHaveCount(0)
	// No tab switch needed; only the save haptic fires once.
	await expect
		.poll(() =>
			page.evaluate(
				() => (window as unknown as { __haptics: string[] }).__haptics,
			),
		)
		.toEqual(['success'])
	expect(
		await prisma.recipe.findFirstOrThrow({
			where: { userId: user.id },
			include: { ingredients: true, instructions: true },
		}),
	).toMatchObject({
		title: 'Toast',
		toTry: true,
		ingredients: [
			expect.objectContaining({
				amount: '1',
				name: expect.stringContaining('bread'),
			}),
		],
		instructions: [expect.objectContaining({ content: 'Toast it.' })],
	})
})

test('an import that had to shorten its title still shows the notice', async ({
	page,
	login,
}) => {
	await login()
	const title = `Slow roasted tomato soup ${'with basil '.repeat(10)}`.trim()
	expect(title.length).toBeGreaterThan(100)
	await page.goto('/recipes/import')
	await page
		.getByLabel('Link or Recipe text', { exact: true })
		.fill(`${title}\nIngredients\n4 tomatoes\nInstructions\nRoast them.`)
	await page.getByRole('button', { name: 'Import', exact: true }).click()

	await expect(page).toHaveURL(savedRecipeUrl)
	await expect(page.getByRole('region', { name: aiNoticeName })).toContainText(
		'We shortened the title to fit.',
	)
})

test('text with neither ingredients nor steps saves nothing and keeps what was pasted', async ({
	page,
	login,
}) => {
	const user = await login()
	await page.goto('/recipes/import')
	const text = 'Family notes\nServe with whatever greens are left.'
	await page.getByLabel('Link or Recipe text', { exact: true }).fill(text)
	await page.getByRole('button', { name: 'Import', exact: true }).click()
	await expect(page.getByText(/Couldn’t find a Recipe/)).toBeVisible()
	await expect(
		page.getByLabel('Link or Recipe text', { exact: true }),
	).toHaveValue(text)
	expect(await prisma.recipe.count({ where: { userId: user.id } })).toBe(0)
})

test('Save to try defaults ON on Import and can be toggled off before importing', async ({
	page,
	login,
}) => {
	const user = await login()
	await page.goto('/recipes/import')
	const toggle = page.getByRole('switch', { name: /Save to try/i })
	await hydrated(toggle)
	await expect(toggle).toHaveAttribute('aria-checked', 'true')
	await toggle.click()
	await expect(toggle).toHaveAttribute('aria-checked', 'false')

	await page
		.getByLabel('Link or Recipe text', { exact: true })
		.fill('Soup\nIngredients\n1 carrot\nInstructions\nBoil.')
	await page.getByRole('button', { name: 'Import', exact: true }).click()
	await expect(page).toHaveURL(savedRecipeUrl)
	expect(
		(await prisma.recipe.findFirstOrThrow({ where: { userId: user.id } }))
			.toTry,
	).toBe(false)
})

test('a user out of AI imports for the day still imports pasted text by falling back to local parsing', async ({
	page,
	login,
}) => {
	const user = await login()
	await prisma.usageEvent.createMany({
		data: Array.from({ length: 10 }, () => ({
			type: 'recipe_extract_llm_call',
			userId: user.id,
		})),
	})
	await page.goto('/recipes/import')
	await page.getByLabel('Link or Recipe text', { exact: true }).fill(original)
	await expect(
		page.getByRole('button', { name: 'Read as written' }),
	).toHaveCount(0)
	await expect(page.getByRole('button', { name: 'Read with AI' })).toHaveCount(
		0,
	)
	await page.getByRole('button', { name: 'Import', exact: true }).click()

	await expect(page).toHaveURL(savedRecipeUrl)
	await expect(
		page.getByRole('heading', { name: 'Chickpea lunch', level: 1 }),
	).toBeVisible()
	expect(await prisma.recipe.count({ where: { userId: user.id } })).toBe(1)
	expect(await prisma.usageEvent.count({ where: { userId: user.id } })).toBe(10)
})

test('a non-JSON-LD page automatically runs AI, saves the Recipe with its link, and shows the AI notice', async ({
	page,
	login,
}) => {
	const user = await login()
	await page.goto('/recipes/import')
	await page
		.getByLabel('Link or Recipe text', { exact: true })
		.fill(E2E_NO_JSONLD_URL)
	await page.getByRole('button', { name: 'Import', exact: true }).click()

	await expect(page).toHaveURL(savedRecipeUrl)
	await expect(
		page.getByRole('heading', { name: 'Lemon Garlic Pasta', level: 1 }),
	).toBeVisible()
	const notice = page.getByRole('region', { name: aiNoticeName })
	await expect(notice).toBeVisible()
	await expect(notice.getByRole('link', { name: 'Edit' })).toBeVisible()
	await expect(notice.getByRole('button', { name: 'Undo' })).toBeVisible()
	await expect(
		notice.getByRole('link', { name: 'Import another' }),
	).toHaveCount(0)
	const saved = await prisma.recipe.findFirstOrThrow({
		where: { userId: user.id },
	})
	expect(saved.sourceUrl).toBe(E2E_NO_JSONLD_URL)
	expect(saved.toTry).toBe(true)
	expect(await prisma.usageEvent.count({ where: { userId: user.id } })).toBe(1)
})

test('a non-JSON-LD AI failure keeps the URL in the composer and saves nothing', async ({
	page,
	login,
}) => {
	const user = await login()
	await prisma.recipeMetadataValue.create({
		data: {
			householdId: user.householdId,
			dimension: 'cuisine',
			name: E2E_UNREADABLE_MARKER,
			nameKey: E2E_UNREADABLE_MARKER.toLowerCase(),
		},
	})
	await page.goto('/recipes/import')
	await page
		.getByLabel('Link or Recipe text', { exact: true })
		.fill(E2E_NO_JSONLD_URL)
	await page.getByRole('button', { name: 'Import', exact: true }).click()

	await expect(page).toHaveURL(/\/recipes\/import$/)
	await expect(
		page.getByText('Couldn’t read a Recipe from this page.'),
	).toBeVisible()
	await expect(
		page.getByLabel('Link or Recipe text', { exact: true }),
	).toHaveValue(E2E_NO_JSONLD_URL)
	expect(await prisma.recipe.count({ where: { userId: user.id } })).toBe(0)
})

test('screenshot picker shows square previews without filenames, allows per-image removal, and notes >5 truncation', async ({
	page,
	login,
}) => {
	await login()
	await page.goto('/recipes/import')
	const tinyPng = Buffer.from(
		'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEUlEQVQI12N4UGWPFTEMLQkAHGBmQW+NP7cAAAAASUVORK5CYII=',
		'base64',
	)
	const input = page.getByLabel('Upload screenshots (up to 5)')
	await input.setInputFiles(
		Array.from({ length: 6 }, (_, index) => ({
			name: `shot-${index + 1}.png`,
			mimeType: 'image/png',
			buffer: tinyPng,
		})),
	)

	await expect(
		page.getByText('Only the first 5 screenshots will be imported.'),
	).toBeVisible()
	await expect(page.locator('[data-screenshot-preview]')).toHaveCount(5)
	await expect(input).toHaveAttribute('tabindex', '-1')
	await expect(page.getByText('shot-1.png')).toHaveCount(0)
	await expect(page.getByText('shot-6.png')).toHaveCount(0)

	await page.getByRole('button', { name: 'Remove screenshot 2' }).click()
	await expect(page.locator('[data-screenshot-preview]')).toHaveCount(4)
	await expect(input).not.toHaveAttribute('tabindex', '-1')
	await expect(
		page.getByText('Only the first 5 screenshots will be imported.'),
	).toHaveCount(0)
	expect(
		await input.evaluate((element: HTMLInputElement) =>
			Array.from(element.files ?? [], (file) => file.name),
		),
	).toEqual(['shot-1.png', 'shot-3.png', 'shot-4.png', 'shot-5.png'])

	// With both text and screenshots, explain clearly that only screenshots import.
	await page
		.getByLabel('Link or Recipe text', { exact: true })
		.fill('Some pasted recipe notes')
	await expect(
		page.getByText('Only your screenshots will be imported.'),
	).toBeVisible()
})

test('Use another link clears the declined shared URL from the composer', async ({
	page,
	login,
}) => {
	await login()
	const offeredUrl = 'https://recipes.example.test/declined'
	await page.goto(`/recipes/import?url=${encodeURIComponent(offeredUrl)}`)
	const useAnother = page.getByRole('link', { name: 'Use another link' })
	await hydrated(useAnother)
	await useAnother.click()
	await expect(page).toHaveURL(/\/recipes\/import$/)
	await expect(
		page.getByLabel('Link or Recipe text', { exact: true }),
	).toHaveValue('')
})

test.describe('on a phone', () => {
	test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

	test('Import is a full-width 48px button up to 767px wide, and a 44px button at the right from 768px, with Write from scratch link', async ({
		page,
		login,
	}) => {
		await login()
		await page.setViewportSize({ width: 767, height: 844 })
		await page.goto('/recipes/import')
		await expect(page.getByRole('tablist')).toHaveCount(0)
		await expect(
			page.getByRole('link', { name: 'Write from scratch' }),
		).toHaveAttribute('href', '/recipes/new')
		const button = page.getByRole('button', { name: 'Import', exact: true })
		const field = page.getByLabel('Link or Recipe text', { exact: true })
		const title = page.getByRole('heading', { level: 1 })
		const edges = async () => {
			const b = (await button.boundingBox())!
			const f = (await field.boundingBox())!
			return {
				height: b.height,
				left: b.x - f.x,
				right: f.x + f.width - (b.x + b.width),
			}
		}
		expect(await edges()).toEqual({ height: 48, left: 0, right: 0 })
		await expect(button).toHaveCSS('font-size', '16px')
		await expect(title).toHaveCSS('font-size', '28px')

		await page.setViewportSize({ width: 768, height: 844 })
		const wide = await edges()
		expect(wide.height).toBe(44)
		expect(wide.right).toBe(0)
		expect(wide.left).toBeGreaterThan(100)
		await expect(button).toHaveCSS('font-size', '16px')
		await expect(title).toHaveCSS('font-size', '28px')
	})
})
