import { RouterContextProvider } from 'react-router'
import { describe, expect, test } from 'vitest'
import { loader as exportAllDataLoader } from '#app/routes/resources/export-all-data.tsx'
import { loader as exportRecipesLoader } from '#app/routes/resources/export-recipes.tsx'
import { parseImportData } from '#app/routes/settings/profile/+backup-format.ts'
import { action as restoreAction } from '#app/routes/settings/profile/import.tsx'
import { importRecipes } from '#app/routes/settings/profile/restore-recipes.server.ts'
import { prisma } from '#app/utils/db.server.ts'
import { createSignedInHousehold } from '#tests/db-utils.ts'
import { BASE_URL, getSessionCookieHeader } from '#tests/utils.ts'
import { exportHouseholdRecipes } from './recipe-export.server.ts'
import '#tests/setup/db-setup.ts'

const ROUTE_ARGS_BASE = {
	params: {},
	context: new RouterContextProvider(),
}

async function seedRichHousehold() {
	const household = await createSignedInHousehold()
	const other = await createSignedInHousehold()

	const cuisine = await prisma.recipeMetadataValue.create({
		data: {
			householdId: household.householdId,
			dimension: 'cuisine',
			name: 'Mexican',
			nameKey: 'mexican',
			sortOrder: 0,
		},
	})

	const salsa = await prisma.recipe.create({
		data: {
			title: 'Salsa verde',
			description: 'Bright green salsa',
			activeTime: 10,
			totalTime: 15,
			yieldAmount: 2,
			yieldLabel: 'cups',
			isFavorite: true,
			toTry: true,
			sourceUrl: 'https://example.test/salsa',
			rawText: 'Salsa verde raw text',
			notes: 'Best chilled',
			userId: household.userId,
			householdId: household.householdId,
			metadataAssignments: { create: { valueId: cuisine.id } },
			ingredients: {
				create: [{ name: 'tomatillos', amount: '1', unit: 'lb', order: 0 }],
			},
			instructions: {
				create: [
					{ content: 'Roast tomatillos.', order: 0 },
					{ content: 'Blend until smooth.', order: 1 },
				],
			},
		},
	})

	await prisma.recipe.create({
		data: {
			title: 'Chilaquiles',
			userId: household.userId,
			householdId: household.householdId,
			ingredients: {
				create: [
					{ name: 'Base', isHeading: true, order: 0 },
					{ name: 'tortilla chips', amount: '6', unit: 'oz', order: 1 },
					{
						name: 'salsa verde',
						amount: '1',
						unit: 'cup',
						linkedRecipeId: salsa.id,
						order: 2,
					},
				],
			},
			instructions: {
				create: [
					{ content: 'Warm salsa.', order: 0 },
					{ content: 'Fold in chips.', order: 1 },
				],
			},
		},
	})

	// Another household's recipe must never leak into the export.
	await prisma.recipe.create({
		data: {
			title: 'Private soup',
			userId: other.userId,
			householdId: other.householdId,
		},
	})

	return { household, salsa }
}

async function fetchJson(
	loader: typeof exportAllDataLoader | typeof exportRecipesLoader,
	session: { id: string },
	path: string,
) {
	const cookie = await getSessionCookieHeader(session)
	const response = await loader({
		...ROUTE_ARGS_BASE,
		pattern: path,
		url: new URL(`${BASE_URL}${path}`),
		request: new Request(`${BASE_URL}${path}`, { headers: { cookie } }),
	})
	return (await response.json()) as Record<string, any>
}

describe('exportHouseholdRecipes', () => {
	test('scopes export to the household and emits export-local refs and string[] instructions', async () => {
		const { household, salsa } = await seedRichHousehold()
		const { recipes, recipeRefById } = await exportHouseholdRecipes(
			household.householdId,
		)

		expect(recipes.map((r) => r.title)).toEqual(['Chilaquiles', 'Salsa verde'])
		expect(recipes[0]!.ref).toBe('r1')
		expect(recipes[1]!.ref).toBe('r2')
		expect(recipeRefById.get(salsa.id)).toBe('r2')
		expect(recipes[0]!.ingredients[2]!.linkedRecipeRef).toBe('r2')
		expect(recipes[0]!.instructions).toEqual(['Warm salsa.', 'Fold in chips.'])
		expect(recipes[1]!.instructions).toEqual([
			'Roast tomatillos.',
			'Blend until smooth.',
		])
	})

	test('full and recipe-only endpoints emit identical recipes payloads with string[] instructions', async () => {
		const { household } = await seedRichHousehold()
		const full = await fetchJson(
			exportAllDataLoader,
			household,
			'/resources/export-all-data',
		)
		const recipeOnly = await fetchJson(
			exportRecipesLoader,
			household,
			'/resources/export-recipes',
		)

		expect(recipeOnly.recipeCount).toBe(2)
		expect(recipeOnly.recipes).toEqual(full.recipes)
		for (const recipe of recipeOnly.recipes) {
			for (const step of recipe.instructions) {
				expect(typeof step).toBe('string')
			}
		}
	})

	test('recipe-only export round-trips cleanly through restore', async () => {
		const { household } = await seedRichHousehold()
		const exported = await fetchJson(
			exportRecipesLoader,
			household,
			'/resources/export-recipes',
		)
		const recipient = await createSignedInHousehold()
		const cookie = await getSessionCookieHeader(recipient)
		const formData = new FormData()
		formData.set(
			'importData',
			new File([JSON.stringify(exported)], 'recipes.json', {
				type: 'application/json',
			}),
		)
		const response = await restoreAction({
			...ROUTE_ARGS_BASE,
			pattern: '/settings/profile/import',
			url: new URL(`${BASE_URL}/settings/profile/import`),
			request: new Request(`${BASE_URL}/settings/profile/import`, {
				method: 'POST',
				headers: { cookie },
				body: formData,
			}),
		})
		expect(response).toMatchObject({
			error: null,
			results: { recipes: { created: 2, errored: 0 } },
		})

		const restored = await prisma.recipe.findMany({
			where: { householdId: recipient.householdId },
			orderBy: { title: 'asc' },
			include: {
				instructions: { orderBy: { order: 'asc' } },
				ingredients: { orderBy: { order: 'asc' } },
			},
		})
		expect(restored.map((r) => r.title)).toEqual(['Chilaquiles', 'Salsa verde'])
		expect(restored.map((r) => r.toTry)).toEqual([false, true])
		expect(restored[0]!.instructions.map((i) => i.content)).toEqual([
			'Warm salsa.',
			'Fold in chips.',
		])
		expect(restored[0]!.ingredients[2]!.linkedRecipeId).toBe(restored[1]!.id)
	})

	test('parseImportData still accepts legacy { content } instruction objects', () => {
		const result = parseImportData({
			recipeCount: 1,
			recipes: [
				{
					title: 'Legacy toast',
					ingredients: [],
					instructions: [{ content: 'Toast bread.' }],
				},
			],
		})
		expect(result).toMatchObject({
			type: 'recipe-only',
			data: {
				recipes: [
					{
						title: 'Legacy toast',
						ingredients: [],
						instructions: [{ content: 'Toast bread.' }],
					},
				],
			},
		})
		expect('type' in result && result.data.recipes[0]?.toTry).toBeUndefined()
	})

	test('importRecipes defaults missing toTry to false for legacy backups', async () => {
		const recipient = await createSignedInHousehold()
		const parsed = parseImportData({
			recipeCount: 1,
			recipes: [
				{
					title: 'Legacy toast',
					ingredients: [{ name: 'bread' }],
					instructions: [{ content: 'Toast bread.' }],
				},
			],
		})
		if (!('type' in parsed))
			throw new Error(`Unexpected error: ${parsed.error}`)
		const stats = await importRecipes(
			parsed.data.recipes,
			{
				titleToIdMap: new Map(),
				refToIdMap: new Map(),
				titleById: new Map(),
			},
			recipient.userId,
			recipient.householdId,
			() => {},
		)
		expect(stats).toEqual({ created: 1, skipped: 0, errored: 0 })
		const created = await prisma.recipe.findFirstOrThrow({
			where: { householdId: recipient.householdId, title: 'Legacy toast' },
			select: { toTry: true },
		})
		expect(created.toTry).toBe(false)
	})
})
