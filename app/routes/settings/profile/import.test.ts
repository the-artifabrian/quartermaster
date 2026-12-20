import { RouterContextProvider } from 'react-router'
import { describe, expect, test } from 'vitest'
import { prisma } from '#app/utils/db.server.ts'
import { MAX_RAW_TEXT_LENGTH } from '#app/utils/recipe-validation.ts'
import { demandIdentity } from '#app/utils/shopping-demand.server.ts'
import { createSignedInHousehold } from '#tests/db-utils.ts'
import { consoleError } from '#tests/setup/setup-test-env.ts'
import { BASE_URL, getSessionCookieHeader } from '#tests/utils.ts'
import { loader as exportLoader } from '../../resources/export-all-data.tsx'
import { loader as recipeExportLoader } from '../../resources/export-recipes.tsx'
import { loader as shoppingLoader } from '../../shopping.tsx'
import { getImportPreview } from './+import-preview.ts'
import { action } from './import.tsx'
import '#tests/setup/db-setup.ts'

const ACTION_ARGS_BASE = {
	params: {},
	context: new RouterContextProvider(),
	pattern: '/settings/profile/import',
	url: new URL(`${BASE_URL}/settings/profile/import`),
}

// The import form sends multipart, the only encoding the action takes.
function formWith(fields: Record<string, string>) {
	const form = new FormData()
	for (const [name, value] of Object.entries(fields)) form.set(name, value)
	return form
}

async function setupUser({ tier = 'pro' as string | null } = {}) {
	const user = await createSignedInHousehold({ name: 'Import Household', tier })
	await prisma.shoppingList.create({
		data: {
			userId: user.userId,
			householdId: user.householdId,
			items: {
				create: {
					name: 'Apples',
					quantity: '2',
					category: 'produce',
					source: 'manual',
				},
			},
		},
	})
	return user
}

async function makeImportRequest(session: { id: string }) {
	const cookie = await getSessionCookieHeader(session)
	return new Request(`${BASE_URL}/settings/profile/import`, {
		method: 'POST',
		headers: { cookie },
		body: formWith({
			importData: JSON.stringify({
				format: 'quartermaster-full-export-v1',
				recipes: [],
				shoppingLists: [
					{
						name: 'Shopping List',
						items: [
							{
								name: 'Apples',
								quantity: '2',
								category: 'produce',
								checked: false,
								source: 'manual',
							},
							{
								name: 'Bananas',
								quantity: '6',
								category: 'produce',
								checked: false,
								source: 'manual',
							},
						],
					},
				],
			}),
		}),
	})
}

test('re-importing a shopping list skips items already in the household list', async () => {
	const session = await setupUser()

	const firstResult = await action({
		request: await makeImportRequest(session),
		...ACTION_ARGS_BASE,
	})
	expect(firstResult).toEqual(
		expect.objectContaining({
			results: expect.objectContaining({
				shoppingLists: { created: 1, skipped: 1 },
			}),
		}),
	)

	const secondResult = await action({
		request: await makeImportRequest(session),
		...ACTION_ARGS_BASE,
	})
	expect(secondResult).toEqual(
		expect.objectContaining({
			results: expect.objectContaining({
				shoppingLists: { created: 0, skipped: 2 },
			}),
		}),
	)

	const shoppingList = await shoppingLoader({
		request: new Request(`${BASE_URL}/shopping`, {
			headers: { cookie: await getSessionCookieHeader(session) },
		}),
		...ACTION_ARGS_BASE,
	})
	expect(
		shoppingList.shoppingList.items.map((item) => item.name).sort(),
	).toEqual(['Apples', 'Bananas'])
	expect(
		shoppingList.shoppingList.items.every((item) => item.horizon === 'next'),
	).toBe(true)
})

describe('Recipe classification recovery', () => {
	test('full recovery preserves assigned and unassigned household values with target identity winning', async () => {
		const source = await setupUser()
		const [levantine, winter, snack] = await Promise.all([
			prisma.recipeMetadataValue.create({
				data: {
					householdId: source.householdId,
					dimension: 'cuisine',
					name: 'Levantine',
					nameKey: 'levantine',
				},
			}),
			prisma.recipeMetadataValue.create({
				data: {
					householdId: source.householdId,
					dimension: 'season',
					name: 'Winter',
					nameKey: 'winter',
					sortOrder: 40,
				},
			}),
			prisma.recipeMetadataValue.create({
				data: {
					householdId: source.householdId,
					dimension: 'course',
					name: 'Snack',
					nameKey: 'snack',
				},
			}),
		])
		await prisma.recipe.create({
			data: {
				title: 'Winter mezze',
				userId: source.userId,
				householdId: source.householdId,
				metadataAssignments: {
					create: [{ valueId: levantine.id }, { valueId: winter.id }],
				},
				ingredients: { create: { name: 'chickpeas', order: 0 } },
				instructions: { create: { content: 'Mix.', order: 0 } },
			},
		})

		const exported = await exportHousehold(source)
		expect(exported.recipeMetadataValues).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ nameKey: 'levantine' }),
				expect.objectContaining({ nameKey: 'winter' }),
				expect.objectContaining({ nameKey: 'snack' }),
			]),
		)
		expect(exported.recipes[0].metadataValues).toHaveLength(2)

		const target = await setupUser()
		const targetLevantine = await prisma.recipeMetadataValue.create({
			data: {
				householdId: target.householdId,
				dimension: 'cuisine',
				name: 'LEVANTINE',
				nameKey: 'levantine',
			},
		})
		await importPayload(target, exported)

		const restored = await prisma.recipe.findFirstOrThrow({
			where: { householdId: target.householdId, title: 'Winter mezze' },
			select: {
				metadataAssignments: {
					select: {
						valueId: true,
						value: { select: { name: true, nameKey: true } },
					},
				},
			},
		})
		expect(restored.metadataAssignments).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					valueId: targetLevantine.id,
					value: { name: 'LEVANTINE', nameKey: 'levantine' },
				}),
				expect.objectContaining({
					value: { name: 'Winter', nameKey: 'winter' },
				}),
			]),
		)
		expect(
			await prisma.recipeMetadataValue.findFirst({
				where: { householdId: target.householdId, nameKey: snack.nameKey },
			}),
		).not.toBeNull()
		expect(
			await prisma.recipeMetadataValue.count({
				where: { householdId: target.householdId, nameKey: 'levantine' },
			}),
		).toBe(1)
	})

	test('Recipe-only recovery recreates the assigned vocabulary', async () => {
		const source = await setupUser()
		const romanian = await prisma.recipeMetadataValue.create({
			data: {
				householdId: source.householdId,
				dimension: 'cuisine',
				name: 'Romanian',
				nameKey: 'romanian',
			},
		})
		await prisma.recipe.create({
			data: {
				title: 'Bean stew',
				userId: source.userId,
				householdId: source.householdId,
				metadataAssignments: { create: { valueId: romanian.id } },
				ingredients: { create: { name: 'beans', order: 0 } },
				instructions: { create: { content: 'Simmer.', order: 0 } },
			},
		})

		const exported = await exportRecipes(source)
		const target = await setupUser()
		await importPayload(target, exported)
		const restored = await prisma.recipe.findFirstOrThrow({
			where: { householdId: target.householdId, title: 'Bean stew' },
			select: {
				metadataAssignments: {
					select: { value: { select: { dimension: true, name: true } } },
				},
			},
		})
		expect(restored.metadataAssignments).toEqual([
			{ value: { dimension: 'cuisine', name: 'Romanian' } },
		])
	})
})

// --- Menu recovery ---

async function importPayload(session: { id: string }, payload: unknown) {
	const cookie = await getSessionCookieHeader(session)
	const request = new Request(`${BASE_URL}/settings/profile/import`, {
		method: 'POST',
		headers: { cookie },
		body: formWith({ importData: JSON.stringify(payload) }),
	})
	return action({ request, ...ACTION_ARGS_BASE })
}

async function exportHousehold(session: { id: string }) {
	const cookie = await getSessionCookieHeader(session)
	const response = await exportLoader({
		request: new Request(`${BASE_URL}/resources/export-all-data`, {
			headers: { cookie },
		}),
		...ACTION_ARGS_BASE,
	})
	return JSON.parse(await response.text()) as Record<string, any>
}

async function exportRecipes(session: { id: string }) {
	const cookie = await getSessionCookieHeader(session)
	const response = await recipeExportLoader({
		request: new Request(`${BASE_URL}/resources/export-recipes`, {
			headers: { cookie },
		}),
		...ACTION_ARGS_BASE,
	})
	return JSON.parse(await response.text()) as Record<string, any>
}

describe('Recipe time and typed yield recovery', () => {
	test('full export and import preserve explicit Recipe metadata', async () => {
		const source = await setupUser()
		await prisma.recipe.create({
			data: {
				title: 'Celebration loaf',
				activeTime: 25,
				totalTime: 180,
				yieldAmount: 2.5,
				yieldLabel: 'large braided loaves for a celebration table',
				userId: source.userId,
				householdId: source.householdId,
				ingredients: { create: { name: 'flour', order: 0 } },
				instructions: {
					create: { content: 'Knead the dough.', order: 0 },
				},
			},
		})

		const exported = await exportHousehold(source)
		expect(exported.recipes).toContainEqual(
			expect.objectContaining({
				title: 'Celebration loaf',
				activeTime: 25,
				totalTime: 180,
				yieldAmount: 2.5,
				yieldLabel: 'large braided loaves for a celebration table',
			}),
		)

		const target = await setupUser()
		await importPayload(target, exported)
		const recovered = await exportHousehold(target)
		expect(recovered.recipes).toContainEqual(
			expect.objectContaining({
				title: 'Celebration loaf',
				activeTime: 25,
				totalTime: 180,
				yieldAmount: 2.5,
				yieldLabel: 'large braided loaves for a celebration table',
			}),
		)
	})

	test('older exports ignore legacy servings and conservatively recover Total only', async () => {
		const target = await setupUser()
		await importPayload(target, {
			format: 'quartermaster-full-export-v1',
			recipes: [
				{
					title: 'Legacy four servings',
					servings: 4,
					prepTime: 10,
					cookTime: 20,
					// Older exports carry this key. The restore ignores it instead of failing
					// the Recipe.
					isAiGenerated: true,
					ingredients: [{ name: 'onion' }],
					instructions: ['Cook the onion.'],
				},
			],
		})

		const recovered = await exportHousehold(target)
		const recipe = recovered.recipes.find(
			(item: { title: string }) => item.title === 'Legacy four servings',
		)
		expect(recipe).toEqual(
			expect.objectContaining({
				activeTime: null,
				totalTime: 30,
				yieldAmount: null,
				yieldLabel: null,
			}),
		)
		expect(recipe).not.toHaveProperty('isAiGenerated')
		expect(recipe).not.toHaveProperty('servings')
		expect(recipe).not.toHaveProperty('prepTime')
		expect(recipe).not.toHaveProperty('cookTime')
	})

	test('Recipe-only export and import preserve explicit metadata', async () => {
		const source = await setupUser()
		await prisma.recipe.create({
			data: {
				title: 'Small jar batch',
				activeTime: 15,
				totalTime: 75,
				yieldAmount: 3.5,
				yieldLabel: 'small jars',
				userId: source.userId,
				householdId: source.householdId,
				ingredients: { create: { name: 'tomatoes', order: 0 } },
				instructions: { create: { content: 'Simmer.', order: 0 } },
			},
		})

		const exported = await exportRecipes(source)
		expect(exported.recipes).toContainEqual(
			expect.objectContaining({
				title: 'Small jar batch',
				activeTime: 15,
				totalTime: 75,
				yieldAmount: 3.5,
				yieldLabel: 'small jars',
			}),
		)

		const target = await setupUser()
		await importPayload(target, exported)
		const recovered = await exportHousehold(target)
		expect(recovered.recipes).toContainEqual(
			expect.objectContaining({
				title: 'Small jar batch',
				activeTime: 15,
				totalTime: 75,
				yieldAmount: 3.5,
				yieldLabel: 'small jars',
			}),
		)
	})

	test('a Recipes-only export keeps the Recipe notes through a restore', async () => {
		const source = await setupUser()
		await prisma.recipe.create({
			data: {
				title: 'Rye starter loaf',
				notes: 'Feed the starter the night before.',
				userId: source.userId,
				householdId: source.householdId,
				ingredients: { create: { name: 'rye flour', order: 0 } },
				instructions: { create: { content: 'Bake.', order: 0 } },
			},
		})

		const exported = await exportRecipes(source)
		const target = await setupUser()
		await importPayload(target, exported)
		const restored = await prisma.recipe.findFirstOrThrow({
			where: { householdId: target.householdId, title: 'Rye starter loaf' },
			select: { notes: true },
		})
		expect(restored.notes).toBe('Feed the starter the night before.')
	})
})

// Heading names here trip neither the ingredient parser's heading heuristics
// ("For the …", trailing colon, short all-caps) nor Shopping's safety net
// (its exact list includes "Garnish" and "Dressing"), so only the preserved
// flag can make them headings.
describe('ingredient heading recovery', () => {
	const sourceIngredients = [
		{ name: 'Salsa verde', isHeading: true },
		{ name: 'flat-leaf parsley', isHeading: false },
		{ name: 'capers', isHeading: false },
		{ name: 'Roast potatoes', isHeading: true },
		{ name: 'waxy potatoes', isHeading: false },
		{ name: 'olive oil', isHeading: false },
	]

	async function createHeadedRecipe(source: {
		userId: string
		householdId: string
	}) {
		// Inserted in reverse so row order disagrees with the stored order: an
		// export that stopped sorting by it would scramble the sections.
		await prisma.recipe.create({
			data: {
				title: 'Chicken with salsa verde',
				userId: source.userId,
				householdId: source.householdId,
				ingredients: {
					create: sourceIngredients
						.map((ingredient, order) => ({ ...ingredient, order }))
						.reverse(),
				},
				instructions: { create: { content: 'Roast and dress.', order: 0 } },
			},
		})
	}

	async function restoredIngredients(householdId: string) {
		return prisma.ingredient.findMany({
			where: { recipe: { householdId } },
			select: { name: true, isHeading: true },
			orderBy: { order: 'asc' },
		})
	}

	test('full export and import keep headings and their positions', async () => {
		const source = await setupUser()
		await createHeadedRecipe(source)

		const target = await setupUser()
		await importPayload(target, await exportHousehold(source))

		expect(await restoredIngredients(target.householdId)).toEqual(
			sourceIngredients,
		)
	})

	test('Recipe-only export and import keep headings and their positions', async () => {
		const source = await setupUser()
		await createHeadedRecipe(source)

		const target = await setupUser()
		await importPayload(target, await exportRecipes(source))

		expect(await restoredIngredients(target.householdId)).toEqual(
			sourceIngredients,
		)
	})

	test('an older export without the flag imports every line as an ingredient, even heading-like ones', async () => {
		const target = await setupUser()
		const result = await importPayload(target, {
			exportedAt: '2026-01-10T12:00:00.000Z',
			recipeCount: 1,
			recipes: [
				{
					title: 'Older salad',
					ingredients: [
						{ name: 'For the dressing:', amount: null, unit: null },
						{ name: 'olive oil', amount: '3', unit: 'tbsp' },
					],
					instructions: [{ content: 'Whisk and toss.' }],
				},
			],
		})

		expect(result).toEqual(
			expect.objectContaining({
				results: expect.objectContaining({
					recipes: { created: 1, skipped: 0, errored: 0 },
				}),
			}),
		)
		expect(await restoredIngredients(target.householdId)).toEqual([
			{ name: 'For the dressing:', isHeading: false },
			{ name: 'olive oil', isHeading: false },
		])
	})
})

describe('sub-Recipe link recovery', () => {
	// "Chicken with salsa verde" sorts before "Salsa verde", so both exports
	// write the link ahead of its target: a restore that resolved links while
	// it was still creating Recipes would miss it.
	async function createLinkedRecipes(source: {
		userId: string
		householdId: string
	}) {
		const salsa = await prisma.recipe.create({
			data: {
				title: 'Salsa verde',
				userId: source.userId,
				householdId: source.householdId,
				ingredients: { create: { name: 'parsley', order: 0 } },
			},
		})
		await prisma.recipe.create({
			data: {
				title: 'Chicken with salsa verde',
				userId: source.userId,
				householdId: source.householdId,
				ingredients: {
					create: [
						{ name: 'chicken thighs', order: 0 },
						{
							name: 'salsa verde',
							amount: '1',
							unit: 'batch',
							order: 1,
							linkedRecipeId: salsa.id,
						},
					],
				},
			},
		})
		return { salsa }
	}

	async function ingredientLinks(householdId: string) {
		const lines = await prisma.ingredient.findMany({
			where: { recipe: { householdId } },
			select: {
				name: true,
				linkedRecipeId: true,
				recipe: { select: { title: true } },
			},
			orderBy: [{ recipe: { title: 'asc' } }, { order: 'asc' }],
		})
		return lines.map((line) => [
			line.recipe.title,
			line.name,
			line.linkedRecipeId,
		])
	}

	async function recipeId(householdId: string, title: string) {
		const recipe = await prisma.recipe.findFirstOrThrow({
			where: { householdId, title },
			select: { id: true },
		})
		return recipe.id
	}

	test('full export and import keep a link to a Recipe in the same file', async () => {
		const source = await setupUser()
		const { salsa } = await createLinkedRecipes(source)

		const target = await setupUser()
		await importPayload(target, await exportHousehold(source))

		// The link lands on the target's own restored Recipe, never on the
		// source household's Recipe, which still exists in this database.
		const restoredSalsaId = await recipeId(target.householdId, 'Salsa verde')
		expect(restoredSalsaId).not.toBe(salsa.id)
		expect(await ingredientLinks(target.householdId)).toEqual([
			['Chicken with salsa verde', 'chicken thighs', null],
			['Chicken with salsa verde', 'salsa verde', restoredSalsaId],
			['Salsa verde', 'parsley', null],
		])
	})

	test('Recipe-only export and import keep a link to a Recipe in the same file', async () => {
		const source = await setupUser()
		const { salsa } = await createLinkedRecipes(source)

		const target = await setupUser()
		await importPayload(target, await exportRecipes(source))

		const restoredSalsaId = await recipeId(target.householdId, 'Salsa verde')
		expect(restoredSalsaId).not.toBe(salsa.id)
		expect(await ingredientLinks(target.householdId)).toEqual([
			['Chicken with salsa verde', 'chicken thighs', null],
			['Chicken with salsa verde', 'salsa verde', restoredSalsaId],
			['Salsa verde', 'parsley', null],
		])
	})

	test('a link whose target is missing from the file restores as a plain ingredient', async () => {
		const source = await setupUser()
		await createLinkedRecipes(source)
		const exported = await exportRecipes(source)
		// The file lost its Salsa verde Recipe, say trimmed by hand.
		exported.recipes = exported.recipes.filter(
			(recipe: { title: string }) => recipe.title !== 'Salsa verde',
		)
		exported.recipeCount = exported.recipes.length

		const target = await setupUser()
		const result = await importPayload(target, exported)

		expect(result).toEqual(
			expect.objectContaining({
				results: expect.objectContaining({
					recipes: { created: 1, skipped: 0, errored: 0 },
				}),
			}),
		)
		expect(await ingredientLinks(target.householdId)).toEqual([
			['Chicken with salsa verde', 'chicken thighs', null],
			['Chicken with salsa verde', 'salsa verde', null],
		])
	})

	test('a ref restores a link only to another Recipe in the same file, and never on a heading', async () => {
		const target = await setupUser()
		const salsaId = (
			await prisma.recipe.create({
				data: {
					title: 'Salsa verde',
					userId: target.userId,
					householdId: target.householdId,
				},
			})
		).id

		await importPayload(target, {
			exportedAt: '2026-09-01T12:00:00.000Z',
			recipeCount: 3,
			recipes: [
				{
					ref: 'r1',
					title: 'Chicken with gravy',
					ingredients: [
						// A database id is not a ref in this file.
						{ name: 'salsa verde', linkedRecipeRef: salsaId },
						// The editor drops links on headings.
						{ name: 'Gravy', isHeading: true, linkedRecipeRef: 'r2' },
						{ name: 'gravy', linkedRecipeRef: 'r2' },
						// The picker leaves out the Recipe being edited.
						{ name: 'leftover chicken', linkedRecipeRef: 'r1' },
						// r3 shares this Recipe's title, so it restores as this
						// Recipe and the link would point back at it.
						{ name: 'roast chicken', linkedRecipeRef: 'r3' },
					],
					instructions: [],
				},
				{ ref: 'r2', title: 'Gravy', ingredients: [], instructions: [] },
				{
					ref: 'r3',
					title: 'chicken with Gravy',
					ingredients: [],
					instructions: [],
				},
			],
		})

		const gravyId = await recipeId(target.householdId, 'Gravy')
		expect(await ingredientLinks(target.householdId)).toEqual([
			['Chicken with gravy', 'salsa verde', null],
			['Chicken with gravy', 'Gravy', null],
			['Chicken with gravy', 'gravy', gravyId],
			['Chicken with gravy', 'leftover chicken', null],
			['Chicken with gravy', 'roast chicken', null],
		])
	})

	test('an older export without link references restores every line unlinked, even one named after a Recipe in the file', async () => {
		const target = await setupUser()
		const result = await importPayload(target, {
			exportedAt: '2026-01-10T12:00:00.000Z',
			recipeCount: 2,
			recipes: [
				{
					title: 'Chicken with salsa verde',
					ingredients: [{ name: 'Salsa verde', amount: '1', unit: 'batch' }],
					instructions: [{ content: 'Roast and dress.' }],
				},
				{
					title: 'Salsa verde',
					ingredients: [{ name: 'parsley' }],
					instructions: [{ content: 'Chop and stir.' }],
				},
			],
		})

		expect(result).toEqual(
			expect.objectContaining({
				results: expect.objectContaining({
					recipes: { created: 2, skipped: 0, errored: 0 },
				}),
			}),
		)
		expect(await ingredientLinks(target.householdId)).toEqual([
			['Chicken with salsa verde', 'Salsa verde', null],
			['Salsa verde', 'parsley', null],
		])
	})

	test('a link to a Recipe the household already has reconnects to that Recipe', async () => {
		const source = await setupUser()
		await createLinkedRecipes(source)
		const exported = await exportHousehold(source)

		const target = await setupUser()
		const householdSalsaId = (
			await prisma.recipe.create({
				data: {
					title: 'Salsa verde',
					userId: target.userId,
					householdId: target.householdId,
					ingredients: { create: { name: 'basil', order: 0 } },
				},
			})
		).id
		const result = await importPayload(target, exported)

		expect(result).toEqual(
			expect.objectContaining({
				results: expect.objectContaining({
					recipes: { created: 1, skipped: 1, errored: 0 },
				}),
			}),
		)
		expect(await ingredientLinks(target.householdId)).toEqual([
			['Chicken with salsa verde', 'chicken thighs', null],
			['Chicken with salsa verde', 'salsa verde', householdSalsaId],
			['Salsa verde', 'basil', null],
		])
	})

	test('a Recipe the household already has keeps its own unlinked lines', async () => {
		const source = await setupUser()
		await createLinkedRecipes(source)
		const exported = await exportHousehold(source)

		const target = await setupUser()
		await prisma.recipe.create({
			data: {
				title: 'Chicken with salsa verde',
				userId: target.userId,
				householdId: target.householdId,
				ingredients: {
					create: [
						{ name: 'chicken thighs', order: 0 },
						{ name: 'salsa verde', order: 1 },
					],
				},
			},
		})
		const result = await importPayload(target, exported)

		expect(result).toEqual(
			expect.objectContaining({
				results: expect.objectContaining({
					recipes: { created: 1, skipped: 1, errored: 0 },
				}),
			}),
		)
		expect(await ingredientLinks(target.householdId)).toEqual([
			['Chicken with salsa verde', 'chicken thighs', null],
			['Chicken with salsa verde', 'salsa verde', null],
			['Salsa verde', 'parsley', null],
		])
	})
})

describe('household Staples recovery', () => {
	test('full export and import preserve canonical rows', async () => {
		const source = await setupUser()
		await prisma.householdIngredient.createMany({
			data: [
				{
					displayName: 'Salt',
					canonicalKey: 'salt',
					isStaple: true,
					householdId: source.householdId,
				},
				{
					displayName: 'Olive oil',
					canonicalKey: 'olive oil',
					isStaple: true,
					householdId: source.householdId,
				},
				{
					displayName: 'Lemons',
					canonicalKey: 'lemons',
					isStaple: false,
					householdId: source.householdId,
				},
			],
		})

		const exported = await exportHousehold(source)
		// The export carries no household cutover field and no Pantry, and a Staple
		// carries no state beyond being one.
		expect(exported).not.toHaveProperty('household')
		expect(exported).not.toHaveProperty('inventory')
		expect(exported.householdIngredients).toEqual([
			{ displayName: 'Lemons', canonicalKey: 'lemons', isStaple: false },
			{ displayName: 'Olive oil', canonicalKey: 'olive oil', isStaple: true },
			{ displayName: 'Salt', canonicalKey: 'salt', isStaple: true },
		])

		const target = await setupUser()
		const result = (await importPayload(target, exported)) as any
		// Only Staples are counted. Lemons comes back too, as a row that isn't
		// one.
		expect(result.results.householdIngredients).toEqual({
			created: 2,
			skipped: 0,
		})
		expect(
			await prisma.householdIngredient.findMany({
				where: { householdId: target.householdId },
				orderBy: { canonicalKey: 'asc' },
				select: {
					displayName: true,
					canonicalKey: true,
					isStaple: true,
				},
			}),
		).toEqual(exported.householdIngredients)
		// Recovery never reaches back into the household it came from.
		expect(
			await prisma.householdIngredient.findMany({
				where: { householdId: source.householdId },
				orderBy: { canonicalKey: 'asc' },
				select: {
					displayName: true,
					canonicalKey: true,
					isStaple: true,
				},
			}),
		).toEqual(exported.householdIngredients)
	})

	test('target and first-imported canonical identities win collisions without changing the source household', async () => {
		const source = await setupUser()
		await prisma.householdIngredient.createMany({
			data: [
				{
					displayName: 'Cumin',
					canonicalKey: 'cumin',
					isStaple: true,
					householdId: source.householdId,
				},
				{
					displayName: 'Salt',
					canonicalKey: 'salt',
					isStaple: true,
					householdId: source.householdId,
				},
			],
		})

		const target = await setupUser()
		await prisma.householdIngredient.create({
			data: {
				displayName: 'Table salt',
				canonicalKey: 'salt',
				isStaple: false,
				householdId: target.householdId,
			},
		})

		const exported = await exportHousehold(source)
		exported.householdIngredients.push({
			displayName: 'cumin',
			canonicalKey: 'cumin',
			isStaple: false,
		})
		const result = (await importPayload(target, exported)) as any

		expect(result.results.householdIngredients).toEqual({
			created: 1,
			skipped: 1,
		})
		expect(
			await prisma.householdIngredient.findMany({
				where: { householdId: target.householdId },
				orderBy: { canonicalKey: 'asc' },
				select: { displayName: true, canonicalKey: true, isStaple: true },
			}),
		).toEqual([
			{ displayName: 'Cumin', canonicalKey: 'cumin', isStaple: true },
			// The target's own row for this identity is not rewritten.
			{ displayName: 'Table salt', canonicalKey: 'salt', isStaple: false },
		])
		expect(
			await prisma.householdIngredient.findMany({
				where: { householdId: source.householdId },
				orderBy: { canonicalKey: 'asc' },
				select: { displayName: true, canonicalKey: true, isStaple: true },
			}),
		).toEqual([
			{ displayName: 'Cumin', canonicalKey: 'cumin', isStaple: true },
			{ displayName: 'Salt', canonicalKey: 'salt', isStaple: true },
		])
	})

	test('an older export carrying Out, a Pantry and a cutover still imports', async () => {
		const target = await setupUser()

		const result = (await importPayload(target, {
			format: 'quartermaster-full-export-v1',
			recipes: [],
			household: { staplesCutoverAt: '2026-08-25T13:00:00.000Z' },
			householdIngredients: [
				{
					displayName: 'Salt',
					canonicalKey: 'salt',
					isStaple: true,
					isOut: true,
				},
				// isOut isn't read at all, so the row is restored as written.
				{
					displayName: 'Lemons',
					canonicalKey: 'lemons',
					isStaple: false,
					isOut: true,
				},
			],
			inventory: [{ name: 'Legacy Vanilla Beans', location: 'pantry' }],
		})) as any

		expect(result.results.householdIngredients).toEqual({
			created: 1,
			skipped: 0,
		})
		expect(result.results).not.toHaveProperty('inventory')
		expect(result.results).not.toHaveProperty('staplesCutoverRestored')
		expect(
			await prisma.householdIngredient.findMany({
				where: { householdId: target.householdId },
				orderBy: { canonicalKey: 'asc' },
				select: { displayName: true, canonicalKey: true, isStaple: true },
			}),
		).toEqual([
			{ displayName: 'Lemons', canonicalKey: 'lemons', isStaple: false },
			{ displayName: 'Salt', canonicalKey: 'salt', isStaple: true },
		])
	})

	test('a Staple the Household has is skipped, and a row that isn’t a Staple never unmarks one', async () => {
		const target = await setupUser()
		await prisma.householdIngredient.createMany({
			data: [
				{
					displayName: 'Salt',
					canonicalKey: 'salt',
					isStaple: true,
					householdId: target.householdId,
				},
				{
					displayName: 'Olive oil',
					canonicalKey: 'olive oil',
					isStaple: true,
					householdId: target.householdId,
				},
			],
		})

		const result = (await importPayload(target, {
			format: 'quartermaster-full-export-v1',
			recipes: [],
			householdIngredients: [
				{ displayName: 'Salt', canonicalKey: 'salt', isStaple: true },
				{
					displayName: 'Olive oil',
					canonicalKey: 'olive oil',
					isStaple: false,
				},
			],
		})) as any

		expect(result.results.householdIngredients).toEqual({
			created: 0,
			skipped: 1,
		})
		expect(
			await prisma.householdIngredient.findMany({
				where: { householdId: target.householdId },
				orderBy: { canonicalKey: 'asc' },
				select: { canonicalKey: true, isStaple: true },
			}),
		).toEqual([
			{ canonicalKey: 'olive oil', isStaple: true },
			{ canonicalKey: 'salt', isStaple: true },
		])
	})

	test('Staples are household-owned, so a free household restores them too', async () => {
		const target = await setupUser({ tier: null })
		const result = (await importPayload(target, {
			format: 'quartermaster-full-export-v1',
			recipes: [],
			householdIngredients: [
				{ displayName: 'Salt', canonicalKey: 'salt', isStaple: true },
			],
		})) as any

		expect(result.results.householdIngredients).toEqual({
			created: 1,
			skipped: 0,
		})
		expect(
			await prisma.householdIngredient.findFirstOrThrow({
				where: { householdId: target.householdId },
				select: { canonicalKey: true, isStaple: true },
			}),
		).toEqual({ canonicalKey: 'salt', isStaple: true })
	})
})

/** Two recipes plus the menu shapes a restore must round-trip: sections, recipe
 * cards with multipliers and notes, a note card with ordered Shopping lines,
 * and a missing card with only its frozen title. */
async function seedMenuFixture(session: {
	userId: string
	householdId: string
}) {
	const hummus = await prisma.recipe.create({
		data: {
			title: 'Hummus',
			userId: session.userId,
			householdId: session.householdId,
		},
	})
	const pita = await prisma.recipe.create({
		data: {
			title: 'Pita',
			userId: session.userId,
			householdId: session.householdId,
		},
	})
	const menu = await prisma.menu.create({
		data: {
			title: 'Feast',
			titleKey: 'feast',
			description: 'Terrace dinner',
			defaultGuestCount: 6,
			householdId: session.householdId,
			sections: {
				create: [
					{
						name: null,
						order: 0,
						items: {
							create: [
								{
									kind: 'recipe',
									order: 0,
									recipeId: hummus.id,
									recipeTitle: 'Hummus',
									scaleMultiplier: 1.5,
									note: 'serve at room temperature',
								},
								{
									kind: 'note',
									order: 1,
									note: 'Drinks: lemonade with mint',
									shoppingLines: {
										create: [
											{ name: 'lemons', quantity: '6', order: 0 },
											{
												name: 'mint',
												quantity: '2',
												unit: 'bunches',
												order: 1,
											},
										],
									},
								},
							],
						},
					},
					{
						name: 'Dessert',
						order: 1,
						items: {
							create: [
								{
									kind: 'recipe',
									order: 0,
									recipeId: pita.id,
									recipeTitle: 'Pita',
									scaleMultiplier: 4,
								},
								{
									kind: 'recipe',
									order: 1,
									recipeId: null,
									recipeTitle: 'Gone Cake',
									scaleMultiplier: 1,
								},
							],
						},
					},
				],
			},
		},
	})
	return { hummus, pita, menu }
}

function loadMenus(householdId: string) {
	return prisma.menu.findMany({
		where: { householdId },
		orderBy: { titleKey: 'asc' },
		include: {
			sections: {
				orderBy: { order: 'asc' },
				include: {
					items: {
						orderBy: { order: 'asc' },
						include: { shoppingLines: { orderBy: { order: 'asc' } } },
					},
				},
			},
		},
	})
}

describe('oversized Recipe source text', () => {
	test('an over-cap rawText is truncated, never costing the Recipe its restore', async () => {
		// rawText is ancillary provenance. Dropping a whole Recipe from a restore
		// because its source text is long would be the worse failure, so the
		// schema truncates instead of rejecting.
		const target = await setupUser()
		await importPayload(target, {
			format: 'quartermaster-full-export-v1',
			recipes: [
				{
					title: 'Scraped with a huge JSON-LD blob',
					rawText: 'x'.repeat(MAX_RAW_TEXT_LENGTH + 25_000),
					ingredients: [{ name: 'onion' }],
					instructions: ['Cook the onion.'],
				},
			],
		})

		const recovered = await exportHousehold(target)
		const recipe = recovered.recipes.find(
			(item: { title: string }) =>
				item.title === 'Scraped with a huge JSON-LD blob',
		)
		expect(recipe).toBeDefined()
		expect(recipe.rawText).toHaveLength(MAX_RAW_TEXT_LENGTH)
	})

	test('a rawText within the cap round-trips untouched', async () => {
		const target = await setupUser()
		const rawText = 'still the original pasted text'
		await importPayload(target, {
			format: 'quartermaster-full-export-v1',
			recipes: [
				{
					title: 'Modest source text',
					rawText,
					ingredients: [{ name: 'onion' }],
					instructions: ['Cook the onion.'],
				},
			],
		})

		const recovered = await exportHousehold(target)
		const recipe = recovered.recipes.find(
			(item: { title: string }) => item.title === 'Modest source text',
		)
		expect(recipe.rawText).toBe(rawText)
	})
})

describe('menu export', () => {
	test('full export carries menus with reference keys, ordering, notes, and lines — no internal ids', async () => {
		const session = await setupUser()
		await seedMenuFixture(session)

		const exported = await exportHousehold(session)

		// Recipes are keyed for reference restore (export-local, not DB ids)
		expect(exported.recipes.map((r: any) => [r.ref, r.title])).toEqual([
			['r1', 'Hummus'],
			['r2', 'Pita'],
		])

		expect(exported.menus).toHaveLength(1)
		const menu = exported.menus[0]
		expect(menu).toMatchObject({
			title: 'Feast',
			description: 'Terrace dinner',
			defaultGuestCount: 6,
		})
		expect(menu.sections.map((s: any) => s.name)).toEqual([null, 'Dessert'])
		expect(menu.sections[0].items).toEqual([
			{
				kind: 'recipe',
				recipeRef: 'r1',
				recipeTitle: 'Hummus',
				scaleMultiplier: 1.5,
				note: 'serve at room temperature',
			},
			{
				kind: 'note',
				text: 'Drinks: lemonade with mint',
				shoppingLines: [
					{ name: 'lemons', quantity: '6', unit: null },
					{ name: 'mint', quantity: '2', unit: 'bunches' },
				],
			},
		])
		// The missing card keeps its frozen title and exports no reference
		expect(menu.sections[1].items[1]).toEqual({
			kind: 'recipe',
			recipeRef: null,
			recipeTitle: 'Gone Cake',
			scaleMultiplier: 1,
			note: null,
		})
		// Internal identifiers never leak into the export
		expect(JSON.stringify(exported.menus)).not.toContain('"id"')
	})
})

describe('menu import', () => {
	test('a full export restores menus into a fresh household with references, ordering, notes, and lines', async () => {
		const source = await setupUser()
		const { hummus } = await seedMenuFixture(source)
		const exported = await exportHousehold(source)

		const target = await setupUser()
		const result = (await importPayload(target, exported)) as any
		expect(result.results.recipes.created).toBe(2)
		expect(result.results.menus).toEqual({
			created: 1,
			skipped: 0,
			errored: 0,
		})

		const [menu] = await loadMenus(target.householdId)
		expect(menu).toMatchObject({
			title: 'Feast',
			titleKey: 'feast',
			description: 'Terrace dinner',
			defaultGuestCount: 6,
		})
		expect(menu!.sections.map((s) => s.name)).toEqual([null, 'Dessert'])

		const [hummusCard, noteCard] = menu!.sections[0]!.items
		// The reference reconnects to the household's own restored Recipe
		const targetHummus = await prisma.recipe.findFirstOrThrow({
			where: { householdId: target.householdId, title: 'Hummus' },
		})
		expect(targetHummus.id).not.toBe(hummus.id)
		expect(hummusCard).toMatchObject({
			kind: 'recipe',
			recipeId: targetHummus.id,
			recipeTitle: 'Hummus',
			scaleMultiplier: 1.5,
			note: 'serve at room temperature',
		})
		expect(noteCard).toMatchObject({
			kind: 'note',
			note: 'Drinks: lemonade with mint',
		})
		expect(
			noteCard!.shoppingLines.map((l) => [l.name, l.quantity, l.unit, l.order]),
		).toEqual([
			['lemons', '6', null, 0],
			['mint', '2', 'bunches', 1],
		])
		// The missing card stays honestly missing — frozen title, no reference
		expect(menu!.sections[1]!.items[1]).toMatchObject({
			kind: 'recipe',
			recipeId: null,
			recipeTitle: 'Gone Cake',
		})
	})

	test('reference keys win over titles; the title fallback applies only when a key is absent', async () => {
		const session = await setupUser()

		const result = (await importPayload(session, {
			format: 'quartermaster-full-export-v1',
			recipes: [
				{ ref: 'a', title: 'Alpha', ingredients: [], instructions: [] },
				{ ref: 'b', title: 'Beta', ingredients: [], instructions: [] },
			],
			menus: [
				{
					title: 'Mixed',
					sections: [
						{
							name: null,
							items: [
								// The key says Beta even though the title says Alpha
								{ kind: 'recipe', recipeRef: 'b', recipeTitle: 'Alpha' },
								// No key (older data): normalized title fallback
								{ kind: 'recipe', recipeTitle: 'alpha' },
								// A key that resolves nowhere never falls back to title
								{ kind: 'recipe', recipeRef: 'zzz', recipeTitle: 'Alpha' },
							],
						},
					],
				},
			],
		})) as any
		expect(result.results.menus.created).toBe(1)

		const alpha = await prisma.recipe.findFirstOrThrow({
			where: { householdId: session.householdId, title: 'Alpha' },
		})
		const beta = await prisma.recipe.findFirstOrThrow({
			where: { householdId: session.householdId, title: 'Beta' },
		})
		const [menu] = await loadMenus(session.householdId)
		const items = menu!.sections[0]!.items
		expect(items.map((i) => i.recipeId)).toEqual([beta.id, alpha.id, null])
		// Default multiplier and frozen titles hold even for unresolved cards
		expect(items.map((i) => i.recipeTitle)).toEqual(['Alpha', 'alpha', 'Alpha'])
		expect(items.map((i) => i.scaleMultiplier)).toEqual([1, 1, 1])
	})

	test('an existing menu wins its normalized title wholesale, and within one import the first occurrence wins', async () => {
		const session = await setupUser()
		const existing = await prisma.menu.create({
			data: {
				title: 'Dinner Party',
				titleKey: 'dinner party',
				householdId: session.householdId,
				sections: {
					create: {
						name: null,
						order: 0,
						items: {
							create: {
								kind: 'note',
								order: 0,
								note: 'the original note',
							},
						},
					},
				},
			},
		})

		const result = (await importPayload(session, {
			format: 'quartermaster-full-export-v1',
			recipes: [],
			menus: [
				{
					title: 'DINNER PARTY',
					sections: [
						{
							name: 'Imported Section',
							items: [{ kind: 'note', text: 'an imported note' }],
						},
					],
				},
				{ title: 'Soirée' },
				{ title: 'soirée' },
			],
		})) as any
		expect(result.results.menus).toEqual({
			created: 1,
			skipped: 2,
			errored: 0,
		})

		// Nothing merged into the existing menu — it won wholesale
		const menus = await loadMenus(session.householdId)
		expect(menus.map((m) => m.title)).toEqual(['Dinner Party', 'Soirée'])
		const kept = menus.find((m) => m.id === existing.id)!
		expect(kept.sections).toHaveLength(1)
		expect(kept.sections[0]!.items.map((i) => i.note)).toEqual([
			'the original note',
		])
		// An imported menu without sections still gets its durable unnamed one
		const soiree = menus.find((m) => m.title === 'Soirée')!
		expect(soiree.sections.map((s) => s.name)).toEqual([null])
	})

	test('pre-menu exports still import, reporting no menu activity', async () => {
		const session = await setupUser()
		const result = (await importPayload(session, {
			format: 'quartermaster-full-export-v1',
			recipes: [{ title: 'Old Recipe', ingredients: [], instructions: [] }],
		})) as any
		expect(result.results.recipes.created).toBe(1)
		expect(result.results.menus).toEqual({
			created: 0,
			skipped: 0,
			errored: 0,
		})
	})

	test('menus, Meals and Shopping all import for free users', async () => {
		const session = await setupUser({ tier: null })
		const result = (await importPayload(session, {
			format: 'quartermaster-full-export-v1',
			recipes: [],
			menus: [
				{
					title: 'Free Menu',
					sections: [
						{ name: null, items: [{ kind: 'note', text: 'still yours' }] },
					],
				},
			],
			mealPlans: [
				{
					weekStart: '2026-08-17T00:00:00.000Z',
					meals: [{ date: '2026-08-19T00:00:00.000Z', genericText: 'Soup' }],
				},
			],
			shoppingLists: [{ name: 'List', items: [{ name: 'apples' }] }],
		})) as any
		expect(result.results.menus.created).toBe(1)
		expect(result.results.meals.created).toBe(1)
		expect(result.results.shoppingLists).toEqual({ created: 1, skipped: 0 })
	})
})

// --- Meal parent recovery ---

/** A week plan carrying the Meal shapes a restore must round-trip: a multi-Recipe
 * dinner with multipliers, cooked state, serving instant/timezone, guest
 * count, a source Menu link with revision, a missing card, and a completed
 * text-only Meal. */
async function seedMealFixture(session: {
	userId: string
	householdId: string
}) {
	const kofta = await prisma.recipe.create({
		data: {
			title: 'Kofta',
			userId: session.userId,
			householdId: session.householdId,
		},
	})
	const salad = await prisma.recipe.create({
		data: {
			title: 'Salad',
			userId: session.userId,
			householdId: session.householdId,
		},
	})
	const menu = await prisma.menu.create({
		data: {
			title: 'Terrace Feast',
			titleKey: 'terrace feast',
			householdId: session.householdId,
			sections: { create: { name: null, order: 0 } },
		},
	})
	const plan = await prisma.mealPlan.create({
		data: {
			householdId: session.householdId,
			weekStart: new Date('2026-08-17T00:00:00.000Z'),
		},
	})
	const revision = new Date('2026-08-18T09:00:00.000Z')
	await prisma.meal.create({
		data: {
			mealPlanId: plan.id,
			date: new Date('2026-08-19T00:00:00.000Z'),
			order: 0,
			label: 'dinner',
			guestCount: 6,
			servingAt: new Date('2026-08-19T17:30:00.000Z'),
			servingTimeZone: 'Europe/Bucharest',
			sourceMenuId: menu.id,
			sourceMenuRevision: revision,
			recipeItems: {
				create: [
					{
						order: 0,
						recipeId: kofta.id,
						recipeTitle: 'Kofta',
						scaleMultiplier: 2.25,
						cooked: true,
					},
					{
						order: 1,
						recipeId: salad.id,
						recipeTitle: 'Salad',
						scaleMultiplier: 1,
					},
					{
						order: 2,
						recipeId: null,
						recipeTitle: 'Gone Cake',
						scaleMultiplier: 0.75,
					},
				],
			},
		},
	})
	await prisma.meal.create({
		data: {
			mealPlanId: plan.id,
			date: new Date('2026-08-19T00:00:00.000Z'),
			order: 1,
			genericText: 'Leftovers',
			completed: true,
		},
	})
	return { kofta, salad, menu, plan, revision }
}

describe('meal export', () => {
	test('full export carries Meal parents with items, refs, order, and serving context — no internal ids', async () => {
		const session = await setupUser()
		await seedMealFixture(session)

		const exported = await exportHousehold(session)

		expect(exported.mealPlans).toHaveLength(1)
		const meals = exported.mealPlans[0].meals
		expect(meals).toEqual([
			{
				ref: 'm1',
				date: '2026-08-19T00:00:00.000Z',
				order: 0,
				label: 'dinner',
				servingAt: '2026-08-19T17:30:00.000Z',
				servingTimeZone: 'Europe/Bucharest',
				genericText: null,
				completed: false,
				guestCount: 6,
				sourceMenuTitle: 'Terrace Feast',
				sourceMenuRevision: '2026-08-18T09:00:00.000Z',
				items: [
					{
						kind: 'recipe',
						recipeRef: 'r1',
						recipeTitle: 'Kofta',
						scaleMultiplier: 2.25,
						note: null,
						cooked: true,
					},
					{
						kind: 'recipe',
						recipeRef: 'r2',
						recipeTitle: 'Salad',
						scaleMultiplier: 1,
						note: null,
						cooked: false,
					},
					{
						kind: 'recipe',
						recipeRef: null,
						recipeTitle: 'Gone Cake',
						scaleMultiplier: 0.75,
						note: null,
						cooked: false,
					},
				],
				sections: [],
			},
			{
				ref: 'm2',
				date: '2026-08-19T00:00:00.000Z',
				order: 1,
				label: null,
				servingAt: null,
				servingTimeZone: null,
				genericText: 'Leftovers',
				completed: true,
				guestCount: null,
				sourceMenuTitle: null,
				sourceMenuRevision: null,
				items: [],
				sections: [],
			},
		])
		expect(JSON.stringify(exported.mealPlans)).not.toContain('"id"')
		// The export carries no fixed-slot entries.
		expect(exported.mealPlans[0].entries).toBeUndefined()
	})
})

describe('meal import', () => {
	test('a full export restores Meals into a fresh household with references, order, and serving context', async () => {
		const source = await setupUser()
		const { kofta, revision } = await seedMealFixture(source)
		const exported = await exportHousehold(source)

		const target = await setupUser()
		const result = (await importPayload(target, exported)) as any
		expect(result.results.meals).toEqual({ created: 2, skipped: 0, errored: 0 })

		const meals = await prisma.meal.findMany({
			where: { mealPlan: { householdId: target.householdId } },
			orderBy: { order: 'asc' },
			include: { recipeItems: { orderBy: { order: 'asc' } } },
		})
		expect(meals).toHaveLength(2)

		const dinner = meals[0]!
		const targetKofta = await prisma.recipe.findFirstOrThrow({
			where: { householdId: target.householdId, title: 'Kofta' },
		})
		expect(targetKofta.id).not.toBe(kofta.id)
		const targetMenu = await prisma.menu.findFirstOrThrow({
			where: { householdId: target.householdId, titleKey: 'terrace feast' },
		})
		expect(dinner).toMatchObject({
			date: new Date('2026-08-19T00:00:00.000Z'),
			order: 0,
			label: 'dinner',
			guestCount: 6,
			servingAt: new Date('2026-08-19T17:30:00.000Z'),
			servingTimeZone: 'Europe/Bucharest',
			genericText: null,
			completed: false,
			sourceMenuId: targetMenu.id,
			sourceMenuRevision: revision,
		})
		expect(
			dinner.recipeItems.map((item) => [
				item.order,
				item.recipeId,
				item.recipeTitle,
				item.scaleMultiplier,
				item.cooked,
			]),
		).toEqual([
			[0, targetKofta.id, 'Kofta', 2.25, true],
			[1, expect.any(String), 'Salad', 1, false],
			// The missing card stays honestly missing — frozen title, no link
			[2, null, 'Gone Cake', 0.75, false],
		])

		const leftovers = meals[1]!
		expect(leftovers).toMatchObject({
			order: 1,
			genericText: 'Leftovers',
			completed: true,
			label: null,
		})
		expect(leftovers.recipeItems).toHaveLength(0)

		// Re-importing the same file is idempotent for Meals.
		const again = (await importPayload(target, exported)) as any
		expect(again.results.meals).toEqual({ created: 0, skipped: 2, errored: 0 })
	})

	test('reference keys win over titles for Meal items, unknown keys stay missing, and titles work without keys', async () => {
		const session = await setupUser()
		const result = (await importPayload(session, {
			format: 'quartermaster-full-export-v1',
			recipes: [
				{ ref: 'a', title: 'Alpha', ingredients: [], instructions: [] },
				{ ref: 'b', title: 'Beta', ingredients: [], instructions: [] },
			],
			mealPlans: [
				{
					weekStart: '2026-08-17T00:00:00.000Z',
					entries: [],
					meals: [
						{
							date: '2026-08-19T00:00:00.000Z',
							order: 0,
							items: [
								{ recipeRef: 'a', recipeTitle: 'Beta' },
								{ recipeRef: 'zz', recipeTitle: 'Ghost' },
								{ recipeTitle: 'Beta' },
							],
						},
					],
				},
			],
		})) as any
		expect(result.results.meals).toEqual({ created: 1, skipped: 0, errored: 0 })

		const alpha = await prisma.recipe.findFirstOrThrow({
			where: { householdId: session.householdId, title: 'Alpha' },
		})
		const beta = await prisma.recipe.findFirstOrThrow({
			where: { householdId: session.householdId, title: 'Beta' },
		})
		const meal = await prisma.meal.findFirstOrThrow({
			where: { mealPlan: { householdId: session.householdId } },
			include: { recipeItems: { orderBy: { order: 'asc' } } },
		})
		expect(
			meal.recipeItems.map((item) => [item.recipeId, item.recipeTitle]),
		).toEqual([
			// The key decides the link; the file's frozen title is preserved
			[alpha.id, 'Beta'],
			// An unknown key restores as a missing card, never a title guess
			[null, 'Ghost'],
			// No key: the normalized title fallback connects
			[beta.id, 'Beta'],
		])
	})

	test('imported Meals append after existing Meals on the same day so order stays contiguous', async () => {
		const session = await setupUser()
		const plan = await prisma.mealPlan.create({
			data: {
				householdId: session.householdId,
				weekStart: new Date('2026-08-17T00:00:00.000Z'),
			},
		})
		await prisma.meal.create({
			data: {
				mealPlanId: plan.id,
				date: new Date('2026-08-19T00:00:00.000Z'),
				order: 0,
				genericText: 'Already here',
			},
		})

		const result = (await importPayload(session, {
			format: 'quartermaster-full-export-v1',
			recipes: [],
			mealPlans: [
				{
					weekStart: '2026-08-17T00:00:00.000Z',
					entries: [],
					meals: [
						{
							date: '2026-08-19T00:00:00.000Z',
							order: 0,
							genericText: 'Leftovers',
						},
					],
				},
			],
		})) as any
		expect(result.results.meals).toEqual({ created: 1, skipped: 0, errored: 0 })

		const meals = await prisma.meal.findMany({
			where: { mealPlanId: plan.id },
			orderBy: { order: 'asc' },
		})
		expect(meals.map((meal) => [meal.order, meal.genericText])).toEqual([
			[0, 'Already here'],
			[1, 'Leftovers'],
		])
	})

	test('a Meal carrying both generic text and Recipe items is rejected as invalid', async () => {
		const session = await setupUser()
		const result = (await importPayload(session, {
			format: 'quartermaster-full-export-v1',
			recipes: [],
			mealPlans: [
				{
					weekStart: '2026-08-17T00:00:00.000Z',
					entries: [],
					meals: [
						{
							date: '2026-08-19T00:00:00.000Z',
							genericText: 'Leftovers',
							items: [{ recipeTitle: 'Kofta' }],
						},
					],
				},
			],
		})) as any
		const body = result.data ?? result
		expect(body.error).toContain(
			'A Meal cannot carry both generic text and snapshot cards',
		)
		expect(
			await prisma.meal.count({
				where: { mealPlan: { householdId: session.householdId } },
			}),
		).toBe(0)
	})

	test('pre-Meal exports still import, reporting no Meal activity', async () => {
		const session = await setupUser()
		const result = (await importPayload(session, {
			format: 'quartermaster-full-export-v1',
			recipes: [],
			mealPlans: [
				{
					weekStart: '2026-08-17T00:00:00.000Z',
					entries: [],
				},
			],
		})) as any
		expect(result.results.meals).toEqual({ created: 0, skipped: 0, errored: 0 })
	})

	test('an export with no meals key restores its fixed-slot entries as Meals under the backfill rules', async () => {
		const session = await setupUser()
		// The entry with no Recipe in the file is logged as a failure.
		consoleError.mockImplementation(() => {})
		const legacyPayload = {
			format: 'quartermaster-full-export-v1',
			recipes: [
				{ title: 'Kofta', servings: 4, ingredients: [], instructions: [] },
				{ title: 'Salad', servings: 6, ingredients: [], instructions: [] },
			],
			mealPlans: [
				{
					weekStart: '2026-08-17T00:00:00.000Z',
					// No `meals` key at all, only fixed-slot entries.
					entries: [
						// Two dinner entries on one day (differing times of day)
						// collapse into one multi-Recipe Meal by UTC day.
						{
							date: '2026-08-19T12:00:00.000Z',
							mealType: 'dinner',
							recipe: 'Kofta',
							servings: 8,
							cooked: true,
						},
						{
							date: '2026-08-19T18:30:00.000Z',
							mealType: 'dinner',
							recipe: 'Salad',
						},
						{
							date: '2026-08-19T00:00:00.000Z',
							mealType: 'breakfast',
							recipe: 'Salad',
							servings: 3,
						},
						// A Recipe that no longer resolves has nothing to restore
						// it as, so the entry fails.
						{
							date: '2026-08-19T00:00:00.000Z',
							mealType: 'lunch',
							recipe: 'Ghost',
						},
					],
				},
			],
		}
		const result = (await importPayload(session, legacyPayload)) as any
		// Each entry is one planned Recipe, counted on its own row rather than
		// as the Meals it becomes. The entry whose Recipe isn't in the file
		// couldn't be restored.
		expect(result.results.mealPlans).toEqual({
			created: 3,
			skipped: 0,
			errored: 1,
		})
		expect(result.results.meals).toEqual({ created: 0, skipped: 0, errored: 0 })

		const meals = await prisma.meal.findMany({
			where: { mealPlan: { householdId: session.householdId } },
			orderBy: { order: 'asc' },
			include: { recipeItems: { orderBy: { order: 'asc' } } },
		})
		// Slot order: breakfast before dinner, dates normalized to UTC midnight.
		expect(
			meals.map((meal) => [
				meal.order,
				meal.label,
				meal.date.toISOString(),
				meal.recipeItems.map((item) => [
					item.recipeTitle,
					item.scaleMultiplier,
					item.cooked,
				]),
			]),
		).toEqual([
			// 3 servings / 6 recipe servings = 0.5×
			[0, 'breakfast', '2026-08-19T00:00:00.000Z', [['Salad', 0.5, false]]],
			[
				1,
				'dinner',
				'2026-08-19T00:00:00.000Z',
				[
					// 8 servings / 4 recipe servings = 2×; no override = 1×
					['Kofta', 2, true],
					['Salad', 1, false],
				],
			],
		])

		// Re-importing the same legacy file is idempotent.
		const again = (await importPayload(session, legacyPayload)) as any
		expect(again.results.mealPlans).toEqual({
			created: 0,
			skipped: 3,
			errored: 1,
		})
		expect(again.results.meals).toEqual({ created: 0, skipped: 0, errored: 0 })
		expect(
			await prisma.meal.count({
				where: { mealPlan: { householdId: session.householdId } },
			}),
		).toBe(2)
	})

	test('entries are ignored when the file also carries Meals — they are the dual-write mirrors', async () => {
		const session = await setupUser()
		const result = (await importPayload(session, {
			format: 'quartermaster-full-export-v1',
			recipes: [
				{ title: 'Kofta', servings: 4, ingredients: [], instructions: [] },
			],
			mealPlans: [
				{
					weekStart: '2026-08-17T00:00:00.000Z',
					entries: [
						{
							date: '2026-08-19T00:00:00.000Z',
							mealType: 'dinner',
							recipe: 'Kofta',
						},
					],
					meals: [
						{
							date: '2026-08-19T00:00:00.000Z',
							order: 0,
							label: 'dinner',
							items: [{ recipeTitle: 'Kofta', scaleMultiplier: 1 }],
						},
					],
				},
			],
		})) as any
		expect(result.results.meals).toEqual({ created: 1, skipped: 0, errored: 0 })
		expect(result.results.mealPlans).toEqual({
			created: 0,
			skipped: 0,
			errored: 0,
		})

		const meals = await prisma.meal.findMany({
			where: { mealPlan: { householdId: session.householdId } },
			include: { recipeItems: true },
		})
		expect(meals).toHaveLength(1)
		expect(meals[0]!.recipeItems).toHaveLength(1)
	})
})

/** A planned Menu snapshot: frozen sections, an item display note, a
 * note card with ordinary Shopping lines, and a missing card. */
async function seedSnapshotMealFixture(session: {
	userId: string
	householdId: string
}) {
	const hummus = await prisma.recipe.create({
		data: {
			title: 'Hummus',
			userId: session.userId,
			householdId: session.householdId,
		},
	})
	const menu = await prisma.menu.create({
		data: {
			title: 'Levantine Feast',
			titleKey: 'levantine feast',
			householdId: session.householdId,
			sections: { create: { name: null, order: 0 } },
		},
	})
	const plan = await prisma.mealPlan.create({
		data: {
			householdId: session.householdId,
			weekStart: new Date('2026-08-31T00:00:00.000Z'),
		},
	})
	const revision = new Date('2026-08-30T10:00:00.000Z')
	const meal = await prisma.meal.create({
		data: {
			mealPlanId: plan.id,
			date: new Date('2026-09-01T00:00:00.000Z'),
			order: 0,
			label: 'dinner',
			guestCount: 8,
			sourceMenuId: menu.id,
			sourceMenuRevision: revision,
		},
	})
	const [starters, mains] = await Promise.all([
		prisma.mealSection.create({
			data: { mealId: meal.id, name: null, order: 0 },
		}),
		prisma.mealSection.create({
			data: { mealId: meal.id, name: 'Mains', order: 1 },
		}),
	])
	await prisma.mealRecipeItem.createMany({
		data: [
			{
				mealId: meal.id,
				sectionId: starters.id,
				order: 0,
				recipeId: hummus.id,
				recipeTitle: 'Hummus',
				scaleMultiplier: 1,
				cooked: true,
			},
			{
				mealId: meal.id,
				sectionId: mains.id,
				order: 0,
				recipeId: null,
				recipeTitle: 'Lost Baklava',
				scaleMultiplier: 2.5,
				note: 'Two oven batches',
			},
			// A Recipe added to the snapshot Meal later — unsectioned
			{
				mealId: meal.id,
				sectionId: null,
				order: 0,
				recipeId: hummus.id,
				recipeTitle: 'Hummus Extra',
				scaleMultiplier: 0.5,
			},
		],
	})
	await prisma.mealNoteItem.create({
		data: {
			mealId: meal.id,
			sectionId: mains.id,
			order: 1,
			text: 'Drinks and candles',
			shoppingLines: {
				create: [
					{ name: 'Lemonade', quantity: '2', unit: 'l', order: 0 },
					{ name: 'Candles', order: 1 },
				],
			},
		},
	})
	return { meal, menu, revision }
}

describe('meal snapshot export/import', () => {
	test('export carries the frozen snapshot and import restores it whole, idempotently', async () => {
		const source = await setupUser()
		await seedSnapshotMealFixture(source)
		const exported = await exportHousehold(source)

		const exportedMeal = exported.mealPlans[0].meals[0]
		expect(exportedMeal.sections).toEqual([
			{
				name: null,
				items: [
					{
						kind: 'recipe',
						recipeRef: 'r1',
						recipeTitle: 'Hummus',
						scaleMultiplier: 1,
						note: null,
						cooked: true,
					},
				],
			},
			{
				name: 'Mains',
				items: [
					{
						kind: 'recipe',
						recipeRef: null,
						recipeTitle: 'Lost Baklava',
						scaleMultiplier: 2.5,
						note: 'Two oven batches',
						cooked: false,
					},
					{
						kind: 'note',
						text: 'Drinks and candles',
						shoppingLines: [
							{ name: 'Lemonade', quantity: '2', unit: 'l' },
							{ name: 'Candles', quantity: null, unit: null },
						],
					},
				],
			},
		])
		expect(exportedMeal.items).toEqual([
			{
				kind: 'recipe',
				recipeRef: 'r1',
				recipeTitle: 'Hummus Extra',
				scaleMultiplier: 0.5,
				note: null,
				cooked: false,
			},
		])
		expect(JSON.stringify(exported.mealPlans)).not.toContain('"id"')

		const target = await setupUser()
		const result = (await importPayload(target, exported)) as any
		expect(result.results.meals).toEqual({ created: 1, skipped: 0, errored: 0 })

		const restored = await prisma.meal.findFirstOrThrow({
			where: { mealPlan: { householdId: target.householdId } },
			include: {
				sections: { orderBy: { order: 'asc' } },
				noteItems: {
					orderBy: { order: 'asc' },
					include: { shoppingLines: { orderBy: { order: 'asc' } } },
				},
				recipeItems: { orderBy: { order: 'asc' } },
			},
		})
		const targetHummus = await prisma.recipe.findFirstOrThrow({
			where: { householdId: target.householdId, title: 'Hummus' },
		})
		const targetMenu = await prisma.menu.findFirstOrThrow({
			where: { householdId: target.householdId, titleKey: 'levantine feast' },
		})
		expect(restored).toMatchObject({
			label: 'dinner',
			guestCount: 8,
			sourceMenuId: targetMenu.id,
			sourceMenuRevision: new Date('2026-08-30T10:00:00.000Z'),
		})
		expect(restored.sections.map((s) => [s.name, s.order])).toEqual([
			[null, 0],
			['Mains', 1],
		])
		const [starters, mains] = restored.sections
		expect(
			restored.recipeItems.map((item) => [
				item.sectionId,
				item.order,
				item.recipeId,
				item.recipeTitle,
				item.scaleMultiplier,
				item.note,
				item.cooked,
			]),
		).toEqual(
			expect.arrayContaining([
				[starters!.id, 0, targetHummus.id, 'Hummus', 1, null, true],
				[mains!.id, 0, null, 'Lost Baklava', 2.5, 'Two oven batches', false],
				[null, 0, targetHummus.id, 'Hummus Extra', 0.5, null, false],
			]),
		)
		expect(restored.noteItems).toMatchObject([
			{ sectionId: mains!.id, order: 1, text: 'Drinks and candles' },
		])
		expect(restored.noteItems[0]!.shoppingLines).toMatchObject([
			{ name: 'Lemonade', quantity: '2', unit: 'l', order: 0 },
			{ name: 'Candles', quantity: null, unit: null, order: 1 },
		])

		// Idempotent: the same file again restores nothing new.
		const again = (await importPayload(target, exported)) as any
		expect(again.results.meals).toEqual({ created: 0, skipped: 1, errored: 0 })

		// Deep round-trip: the target's own export reproduces the Meal payload.
		const reExported = await exportHousehold(target)
		expect(reExported.mealPlans).toEqual(exported.mealPlans)
	})

	test('a note-only snapshot Meal restores without Recipe items', async () => {
		const source = await setupUser()
		const plan = await prisma.mealPlan.create({
			data: {
				householdId: source.householdId,
				weekStart: new Date('2026-08-31T00:00:00.000Z'),
			},
		})
		const meal = await prisma.meal.create({
			data: {
				mealPlanId: plan.id,
				date: new Date('2026-09-02T00:00:00.000Z'),
				order: 0,
			},
		})
		const section = await prisma.mealSection.create({
			data: { mealId: meal.id, name: 'Reminders', order: 0 },
		})
		await prisma.mealNoteItem.create({
			data: {
				mealId: meal.id,
				sectionId: section.id,
				order: 0,
				text: 'Set the table early',
			},
		})
		const exported = await exportHousehold(source)

		const target = await setupUser()
		const result = (await importPayload(target, exported)) as any
		expect(result.results.meals).toEqual({ created: 1, skipped: 0, errored: 0 })
		const restored = await prisma.meal.findFirstOrThrow({
			where: { mealPlan: { householdId: target.householdId } },
			include: {
				recipeItems: true,
				sections: true,
				noteItems: true,
			},
		})
		expect(restored.genericText).toBeNull()
		expect(restored.recipeItems).toHaveLength(0)
		expect(restored.sections.map((s) => s.name)).toEqual(['Reminders'])
		expect(restored.noteItems.map((n) => n.text)).toEqual([
			'Set the table early',
		])
	})
})

describe('Shopping contribution recovery', () => {
	test('round-trips Meal refs, fingerprints, orphan state, and exact checked-row identity idempotently', async () => {
		const source = await setupUser()
		const lemonIdentity = demandIdentity('lemons')
		const candleIdentity = demandIdentity('candles')
		const plan = await prisma.mealPlan.create({
			data: {
				householdId: source.householdId,
				weekStart: new Date('2026-09-07T00:00:00.000Z'),
			},
		})
		const meal = await prisma.meal.create({
			data: {
				mealPlanId: plan.id,
				date: new Date('2026-09-08T00:00:00.000Z'),
				order: 0,
				genericText: 'Contribution recovery fixture',
			},
		})
		const list = await prisma.shoppingList.findFirstOrThrow({
			where: { householdId: source.householdId },
		})
		const lemons = await prisma.shoppingListItem.create({
			data: {
				listId: list.id,
				// A Meal-fed row can be renamed without moving its contribution. The
				// restore must keep that state as it is.
				name: 'Citrus basket',
				quantity: '2',
				checked: true,
				source: 'manual',
				category: 'produce',
				horizon: 'later',
			},
		})
		const candles = await prisma.shoppingListItem.create({
			data: {
				listId: list.id,
				name: 'candles',
				quantity: '1',
				unit: 'box',
				checked: false,
				source: 'meal',
				category: 'other',
			},
		})
		await prisma.mealShoppingContribution.createMany({
			data: [
				{
					mealId: meal.id,
					itemId: lemons.id,
					canonicalName: lemonIdentity,
					name: 'lemons',
					quantity: '6',
					unit: null,
				},
				{
					mealId: null,
					itemId: candles.id,
					canonicalName: candleIdentity,
					name: 'candles',
					quantity: '1',
					unit: 'box',
				},
				// Two deleted Meals may leave indistinguishable orphan records.
				// Both remain current displayed demand and must survive recovery.
				{
					mealId: null,
					itemId: candles.id,
					canonicalName: candleIdentity,
					name: 'candles',
					quantity: '1',
					unit: 'box',
				},
			],
		})

		const exported = await exportHousehold(source)
		expect(exported.mealPlans[0].meals[0].ref).toBe('m1')
		expect(
			exported.shoppingLists[0].items.find(
				(item: any) => item.name === 'Citrus basket',
			),
		).toMatchObject({
			checked: true,
			horizon: 'later',
			mealContributions: [
				{
					sourceMealRef: 'm1',
					orphaned: false,
					fingerprint: {
						canonicalName: lemonIdentity,
						name: 'lemons',
						quantity: '6',
						unit: null,
					},
				},
			],
		})
		expect(
			exported.shoppingLists[0].items.find(
				(item: any) => item.name === 'candles',
			).mealContributions,
		).toEqual([
			{
				sourceMealRef: null,
				orphaned: true,
				fingerprint: {
					canonicalName: candleIdentity,
					name: 'candles',
					quantity: '1',
					unit: 'box',
				},
			},
			{
				sourceMealRef: null,
				orphaned: true,
				fingerprint: {
					canonicalName: candleIdentity,
					name: 'candles',
					quantity: '1',
					unit: 'box',
				},
			},
		])

		const target = await setupUser()
		await importPayload(target, exported)
		const targetLemons = await prisma.shoppingListItem.findFirstOrThrow({
			where: {
				list: { householdId: target.householdId },
				name: 'Citrus basket',
			},
		})
		const restored = await prisma.mealShoppingContribution.findMany({
			where: { item: { list: { householdId: target.householdId } } },
			orderBy: { canonicalName: 'asc' },
		})
		expect(targetLemons).toMatchObject({ checked: true, horizon: 'later' })
		expect(restored).toHaveLength(3)
		expect(
			restored.find((entry) => entry.canonicalName === lemonIdentity),
		).toMatchObject({
			itemId: targetLemons.id,
			mealId: expect.any(String),
			name: 'lemons',
			quantity: '6',
			unit: null,
		})
		expect(
			restored.filter((entry) => entry.canonicalName === candleIdentity),
		).toHaveLength(2)
		expect(
			restored
				.filter((entry) => entry.canonicalName === candleIdentity)
				.every((entry) => entry.mealId == null),
		).toBe(true)

		await importPayload(target, exported)
		expect(
			await prisma.mealShoppingContribution.count({
				where: { item: { list: { householdId: target.householdId } } },
			}),
		).toBe(3)
		const reExported = await exportHousehold(target)
		expect(reExported.shoppingLists).toEqual(exported.shoppingLists)
	})
})

test('each preview count is what its results row adds up to, on a first import and again', async () => {
	consoleError.mockImplementation(() => {})
	const session = await setupUser()
	const file = {
		format: 'quartermaster-full-export-v1',
		recipes: [
			{ title: 'Kofta', ingredients: [], instructions: [] },
			{ title: 'Salad', ingredients: [], instructions: [] },
		],
		householdIngredients: [
			{ displayName: 'Salt', canonicalKey: 'salt', isStaple: true },
			{ displayName: 'Lemons', canonicalKey: 'lemons', isStaple: false },
		],
		mealPlans: [
			{
				weekStart: '2026-08-17T00:00:00.000Z',
				meals: [
					{
						date: '2026-08-19T00:00:00.000Z',
						items: [{ recipeTitle: 'Kofta', scaleMultiplier: 1 }],
					},
				],
				entries: [
					{
						date: '2026-08-19T00:00:00.000Z',
						mealType: 'dinner',
						recipe: 'Kofta',
					},
				],
			},
			{
				weekStart: '2026-08-24T00:00:00.000Z',
				entries: [
					{
						date: '2026-08-26T00:00:00.000Z',
						mealType: 'dinner',
						recipe: 'Kofta',
					},
					{
						date: '2026-08-26T00:00:00.000Z',
						mealType: 'dinner',
						recipe: 'Salad',
					},
					{
						date: '2026-08-26T00:00:00.000Z',
						mealType: 'lunch',
						recipe: 'Ghost',
					},
				],
			},
		],
		shoppingLists: [
			{ name: 'Shopping', items: [{ name: 'lemons' }, { name: 'bread' }] },
		],
	}
	const preview = getImportPreview(file)
	if ('error' in preview) throw new Error(preview.error)
	const total = (counts: {
		created: number
		skipped: number
		errored?: number
	}) => counts.created + counts.skipped + (counts.errored ?? 0)

	for (const attempt of ['first', 'again']) {
		const { results } = (await importPayload(session, file)) as any
		expect({ attempt, ...preview }).toMatchObject({
			attempt,
			recipes: total(results.recipes),
			staples: total(results.householdIngredients),
			meals: total(results.meals),
			olderPlannedRecipes: total(results.mealPlans),
			shoppingItems: total(results.shoppingLists),
		})
	}
})

test('export and restore preserve Recipe.copiedFromRecipeId and skip renamed duplicates', async () => {
	const source = await setupUser()
	const copiedId = 'shared-recipe-source-123'
	await prisma.recipe.create({
		data: {
			title: 'Shared Soup',
			userId: source.userId,
			householdId: source.householdId,
			copiedFromRecipeId: copiedId,
			ingredients: { create: [{ name: 'Water', order: 0 }] },
			instructions: { create: [{ content: 'Boil', order: 0 }] },
		},
	})
	const exportRes = await exportLoader({
		request: new Request(`${BASE_URL}/resources/export-all-data`, {
			headers: { cookie: await getSessionCookieHeader(source) },
		}),
		params: {},
		context: new RouterContextProvider(),
		pattern: '/resources/export-all-data',
		url: new URL(`${BASE_URL}/resources/export-all-data`),
	})
	const exported = (await exportRes.json()) as {
		recipes: Array<{ ref: string; title: string; copiedFromRecipeId?: string }>
	}
	const exportedSoup = exported.recipes.find((r) => r.title === 'Shared Soup')
	expect(exportedSoup?.copiedFromRecipeId).toBe(copiedId)

	// Recipe-only export also preserves copiedFromRecipeId.
	const recipeExportRes = await recipeExportLoader({
		request: new Request(`${BASE_URL}/resources/export-recipes`, {
			headers: { cookie: await getSessionCookieHeader(source) },
		}),
		params: {},
		context: new RouterContextProvider(),
		pattern: '/resources/export-recipes',
		url: new URL(`${BASE_URL}/resources/export-recipes`),
	})
	const recipeOnlyExport = (await recipeExportRes.json()) as {
		recipes: Array<{ title: string; copiedFromRecipeId?: string }>
	}
	expect(
		recipeOnlyExport.recipes.find((r) => r.title === 'Shared Soup')
			?.copiedFromRecipeId,
	).toBe(copiedId)

	const target = await setupUser()
	const firstImport = (await importPayload(target, exported)) as {
		results: { recipes: { created: number; skipped: number } }
	}
	expect(firstImport.results.recipes).toMatchObject({ created: 1, skipped: 0 })
	const restored = await prisma.recipe.findFirstOrThrow({
		where: { householdId: target.householdId, copiedFromRecipeId: copiedId },
	})
	// Rename the restored copy locally, then re-import with a Menu pointing at ref.
	await prisma.recipe.update({
		where: { id: restored.id },
		data: { title: 'My Renamed Soup' },
	})
	const secondPayload = {
		...exported,
		menus: [
			{
				title: 'Winter Dinner',
				sections: [
					{
						name: null,
						items: [
							{
								kind: 'recipe',
								recipeRef: exportedSoup!.ref,
								recipeTitle: 'Shared Soup',
							},
						],
					},
				],
			},
		],
	}
	const secondImport = (await importPayload(target, secondPayload)) as {
		results: { recipes: { created: number; skipped: number } }
	}
	expect(secondImport.results.recipes).toMatchObject({ created: 0, skipped: 1 })
	expect(
		await prisma.recipe.count({ where: { householdId: target.householdId } }),
	).toBe(1)
	const menuItem = await prisma.menuItem.findFirstOrThrow({
		where: { section: { menu: { householdId: target.householdId } } },
	})
	expect(menuItem.recipeId).toBe(restored.id)
})

test('restore accepts composite Shopping quantities longer than 50 characters', async () => {
	const session = await setupUser()
	const longQuantity =
		'2 cups + 3 tbsp + 1/2 tsp + 4 oz + 250 g + 100 ml + 1 bunch + 2 sprigs'
	expect(longQuantity.length).toBeGreaterThan(50)
	const payload = {
		format: 'quartermaster-full-export-v1',
		recipes: [],
		mealPlans: [
			{
				weekStart: '2026-11-16T00:00:00.000Z',
				meals: [
					{
						ref: 'm1',
						date: '2026-11-17T00:00:00.000Z',
						genericText: 'Feast',
					},
				],
			},
		],
		shoppingLists: [
			{
				name: 'Shopping List',
				items: [
					{
						name: 'Herbs',
						quantity: longQuantity,
						unit: null,
						category: 'produce',
						checked: false,
						source: 'meal',
						mealContributions: [
							{
								sourceMealRef: 'm1',
								orphaned: false,
								fingerprint: {
									canonicalName: 'herb',
									name: 'Herbs',
									quantity: longQuantity,
									unit: null,
								},
							},
						],
					},
				],
			},
		],
	}
	const result = (await importPayload(session, payload)) as {
		error?: string | null
		results?: { shoppingLists: { created: number; skipped: number } }
	}
	expect(result.error ?? null).toBeNull()
	expect(result.results?.shoppingLists).toEqual({ created: 1, skipped: 0 })
	const saved = await prisma.shoppingListItem.findFirstOrThrow({
		where: { list: { householdId: session.householdId }, name: 'Herbs' },
		include: { mealContributions: true },
	})
	expect(saved.quantity).toBe(longQuantity)
	expect(saved.mealContributions[0]?.quantity).toBe(longQuantity)
})
