import { readFile } from 'node:fs/promises'
import { type Page } from '@playwright/test'
import { getWeekStart } from '#app/utils/date.ts'
import { prisma } from '#app/utils/db.server.ts'
import {
	expect,
	hydrated,
	test,
	waitForHydration,
} from '#tests/playwright-utils.ts'

// "Salsa verde" trips none of the name heuristics (the parser's "For the …",
// trailing colon, all caps; Shopping's exact list of words like "Garnish"), so
// only the restored flag keeps it a heading.
test('a Recipe restored from its export keeps its heading out of checks and Shopping', async ({
	page,
	login,
}) => {
	test.setTimeout(30_000)
	const user = await login()
	const original = await prisma.recipe.create({
		data: {
			title: 'Roast chicken',
			userId: user.id,
			householdId: user.householdId,
			ingredients: {
				create: [
					{ name: 'Salsa verde', isHeading: true, order: 0 },
					{ name: 'parsley', amount: '1', unit: 'bunch', order: 1 },
					{ name: 'capers', amount: '2', unit: 'tbsp', order: 2 },
				],
			},
			instructions: { create: { content: 'Roast and dress.', order: 0 } },
		},
	})

	await page.goto('/settings/profile')
	const downloading = page.waitForEvent('download')
	await page.getByRole('link', { name: 'Export Recipes' }).click()
	const download = await downloading
	const exportFile = await readFile(await download.path())

	// The Recipe is lost, then restored from that file.
	await prisma.recipe.delete({ where: { id: original.id } })
	await page.goto('/settings/profile/import')
	await page.getByLabel('Select export file').setInputFiles({
		name: download.suggestedFilename(),
		mimeType: 'application/json',
		buffer: exportFile,
	})
	await page.getByRole('button', { name: 'Import', exact: true }).click()
	await expect(page.getByRole('link', { name: 'View Recipes' })).toBeVisible()

	const restored = await prisma.recipe.findFirstOrThrow({
		where: { householdId: user.householdId, title: 'Roast chicken' },
		select: {
			id: true,
			ingredients: {
				select: { name: true, isHeading: true },
				orderBy: { order: 'asc' },
			},
		},
	})
	expect(restored.ingredients).toEqual([
		{ name: 'Salsa verde', isHeading: true },
		{ name: 'parsley', isHeading: false },
		{ name: 'capers', isHeading: false },
	])

	// Detail shows it as a section heading: no check, no add-to-Shopping.
	await page.goto(`/recipes/${restored.id}`)
	await expect(page.getByText('Salsa verde', { exact: true })).toBeVisible()
	await expect(page.getByRole('checkbox', { name: 'Salsa verde' })).toHaveCount(
		0,
	)
	await expect(page.getByRole('checkbox', { name: 'parsley' })).toBeVisible()
	await expect(page.getByRole('checkbox', { name: 'capers' })).toBeVisible()
	await expect(
		page.getByRole('button', { name: 'Add to Shopping' }),
	).toHaveCount(2)

	// The picker folds Meals from before today, so plan this one for today.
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
					label: 'dinner',
					recipeItems: {
						create: {
							order: 0,
							recipeId: restored.id,
							recipeTitle: 'Roast chicken',
							scaleMultiplier: 1,
						},
					},
				},
			},
		},
	})

	await page.goto('/shopping')
	await page.getByRole('button', { name: /from plan/i }).click()
	await expect(page.getByRole('button', { name: /^parsley/ })).toBeVisible()
	await expect(page.getByRole('button', { name: /^capers/ })).toBeVisible()
	await expect(page.getByRole('button', { name: /salsa verde/i })).toHaveCount(
		0,
	)
	await page.getByRole('button', { name: 'Add 2 from 1 Meal' }).click()
	await expect(page.getByText('capers', { exact: true })).toBeVisible()

	const shoppingNames = await prisma.shoppingListItem.findMany({
		where: { list: { householdId: user.householdId } },
		select: { name: true },
		orderBy: { name: 'asc' },
	})
	expect(shoppingNames).toEqual([{ name: 'capers' }, { name: 'parsley' }])
})

test('a Recipe restored from its export still opens its sub-Recipe', async ({
	page,
	login,
}) => {
	test.setTimeout(30_000)
	const user = await login()
	const salsa = await prisma.recipe.create({
		data: {
			title: 'Salsa verde',
			userId: user.id,
			householdId: user.householdId,
			ingredients: { create: { name: 'parsley', order: 0 } },
			instructions: { create: { content: 'Chop and stir.', order: 0 } },
		},
	})
	const chicken = await prisma.recipe.create({
		data: {
			title: 'Chicken with salsa verde',
			userId: user.id,
			householdId: user.householdId,
			ingredients: {
				create: [
					{ name: 'chicken thighs', amount: '6', order: 0 },
					{
						name: 'salsa verde',
						amount: '1',
						unit: 'batch',
						order: 1,
						linkedRecipeId: salsa.id,
					},
				],
			},
			instructions: { create: { content: 'Roast and dress.', order: 0 } },
		},
	})

	await page.goto('/settings/profile')
	const downloading = page.waitForEvent('download')
	await page.getByRole('link', { name: 'Export all data' }).click()
	const download = await downloading
	const exportFile = await readFile(await download.path())

	// Both Recipes are lost, then restored from that file.
	await prisma.recipe.deleteMany({
		where: { id: { in: [chicken.id, salsa.id] } },
	})
	await page.goto('/settings/profile/import')
	await page.getByLabel('Select export file').setInputFiles({
		name: download.suggestedFilename(),
		mimeType: 'application/json',
		buffer: exportFile,
	})
	await page.getByRole('button', { name: 'Import', exact: true }).click()
	await expect(page.getByRole('link', { name: 'View Recipes' })).toBeVisible()

	const restoredSalsa = await prisma.recipe.findFirstOrThrow({
		where: { householdId: user.householdId, title: 'Salsa verde' },
		select: { id: true },
	})
	const restoredChicken = await prisma.recipe.findFirstOrThrow({
		where: { householdId: user.householdId, title: 'Chicken with salsa verde' },
		select: {
			id: true,
			ingredients: {
				select: { name: true, linkedRecipeId: true },
				orderBy: { order: 'asc' },
			},
		},
	})
	expect(restoredChicken.ingredients).toEqual([
		{ name: 'chicken thighs', linkedRecipeId: null },
		{ name: 'salsa verde', linkedRecipeId: restoredSalsa.id },
	])

	// Recipe detail opens the restored sub-Recipe from the linked line.
	await page.goto(`/recipes/${restoredChicken.id}`)
	await expect(page.getByRole('link', { name: 'chicken thighs' })).toHaveCount(
		0,
	)
	await page.getByRole('link', { name: 'salsa verde', exact: true }).click()
	await expect(page).toHaveURL(new RegExp(`/recipes/${restoredSalsa.id}$`))
	await expect(
		page.getByRole('heading', { level: 1, name: 'Salsa verde' }),
	).toBeVisible()
})

test('a Free user restores Plan and Shopping from a full export, and sees which Meal failed', async ({
	page,
	login,
}) => {
	test.setTimeout(30_000)
	const user = await login()
	const exportFile = JSON.stringify({
		format: 'quartermaster-full-export-v1',
		recipes: [
			{
				ref: 'r1',
				title: 'Lentil soup',
				ingredients: [{ name: 'lentils' }],
				instructions: ['Simmer.'],
			},
		],
		mealPlans: [
			{
				weekStart: '2026-10-19T00:00:00.000Z',
				meals: [
					{
						date: '2026-10-21T00:00:00.000Z',
						label: 'dinner',
						items: [{ recipeRef: 'r1', recipeTitle: 'Lentil soup' }],
					},
					// An unreadable date: this Meal can't be restored.
					{ date: 'the 22nd', genericText: 'Takeaway' },
				],
			},
		],
		shoppingLists: [
			{ name: 'Shopping', items: [{ name: 'lemons', quantity: '2' }] },
		],
	})

	await page.goto('/settings/profile/import')
	await page.getByLabel('Select export file').setInputFiles({
		name: 'quartermaster-export.json',
		mimeType: 'application/json',
		buffer: Buffer.from(exportFile),
	})
	await page.getByRole('button', { name: 'Import', exact: true }).click()
	await expect(page.getByRole('link', { name: 'View Recipes' })).toBeVisible()
	const mealsRow = page.getByText('Meals', { exact: true }).locator('..')
	await expect(mealsRow).toContainText('1 imported')
	await expect(mealsRow).toContainText('1 failed')
	await expect(
		page.getByText('Imported 3 items. 1 Meal couldn’t be restored.'),
	).toBeVisible()

	const meals = await prisma.meal.findMany({
		where: { mealPlan: { householdId: user.householdId } },
		select: {
			label: true,
			genericText: true,
			recipeItems: { select: { recipeTitle: true } },
		},
	})
	expect(meals).toEqual([
		{
			label: 'dinner',
			genericText: null,
			recipeItems: [{ recipeTitle: 'Lentil soup' }],
		},
	])
	expect(
		await prisma.shoppingListItem.findMany({
			where: { list: { householdId: user.householdId } },
			select: { name: true, quantity: true },
		}),
	).toEqual([{ name: 'lemons', quantity: '2' }])

	await page.setViewportSize({ width: 390, height: 844 })
	await page.goto('/plan?weekStart=2026-10-19')
	await expect(
		page.getByTestId('mobile-plan').getByText('Lentil soup'),
	).toBeVisible()
	await expect(page.getByText('Takeaway')).toHaveCount(0)

	await page.goto('/shopping')
	await expect(page.getByLabel('lemons shopping item')).toContainText('2')
})

/**
 * A row of the Import data preview or results. Its text runs the label and
 * what follows it together, such as "Meals1 imported".
 */
function importRow(page: Page, label: string) {
	return page.getByRole('main').getByText(label, { exact: true }).locator('..')
}

test('a Staple deleted after a full export comes back as a Staple', async ({
	page,
	login,
}) => {
	test.setTimeout(30_000)
	const user = await login()
	await prisma.householdIngredient.createMany({
		data: [
			{ displayName: 'Salt', canonicalKey: 'salt', isStaple: true },
			{ displayName: 'Olive oil', canonicalKey: 'olive oil', isStaple: true },
		].map((staple) => ({ ...staple, householdId: user.householdId })),
	})
	const exportFile = await (
		await page.request.get('/resources/export-all-data')
	).body()
	const isSalt = () =>
		prisma.householdIngredient
			.findFirstOrThrow({
				where: { householdId: user.householdId, canonicalKey: 'salt' },
				select: { isStaple: true },
			})
			.then((row) => row.isStaple)

	await page.goto('/staples')
	const deleteSalt = page.getByRole('button', { name: 'Delete Salt' })
	await hydrated(deleteSalt)
	await deleteSalt.click()
	await expect.poll(isSalt).toBe(false)

	await page.goto('/settings/profile/import')
	await waitForHydration(page)
	await page.getByLabel('Select export file').setInputFiles({
		name: 'quartermaster-export.json',
		mimeType: 'application/json',
		buffer: exportFile,
	})
	await expect(importRow(page, 'Staples')).toContainText('2')
	await page.getByRole('button', { name: 'Import', exact: true }).click()
	await expect(page.getByRole('link', { name: 'View Recipes' })).toBeVisible()
	await expect(importRow(page, 'Staples')).toContainText('1 imported')
	await expect(importRow(page, 'Staples')).toContainText('1 skipped')
	expect(await isSalt()).toBe(true)

	await page.goto('/staples')
	await expect(page.getByRole('button', { name: 'Delete Salt' })).toBeVisible()
})

test('an older file’s planned Recipes and the Shopping items are counted one by one', async ({
	page,
	login,
}) => {
	test.setTimeout(30_000)
	const user = await login()
	const lentils = { date: '2026-10-21T00:00:00.000Z', mealType: 'dinner' }
	const exportFile = JSON.stringify({
		format: 'quartermaster-full-export-v1',
		recipes: [
			{
				ref: 'r1',
				title: 'Lentil soup',
				ingredients: [{ name: 'lentils' }],
				instructions: ['Simmer.'],
			},
		],
		mealPlans: [
			// This week has Meals, so its entries are only a copy of them.
			{
				weekStart: '2026-10-19T00:00:00.000Z',
				meals: [
					{
						date: lentils.date,
						label: 'dinner',
						items: [{ recipeRef: 'r1', recipeTitle: 'Lentil soup' }],
					},
				],
				entries: [{ ...lentils, recipe: 'Lentil soup' }],
			},
			// A week saved before Meals: one entry per planned Recipe.
			{
				weekStart: '2026-10-26T00:00:00.000Z',
				entries: [
					{
						date: '2026-10-28T00:00:00.000Z',
						mealType: 'dinner',
						recipe: 'Lentil soup',
					},
					// Not in the file, so it can't be planned.
					{
						date: '2026-10-28T00:00:00.000Z',
						mealType: 'lunch',
						recipe: 'Pancakes',
					},
				],
			},
		],
		shoppingLists: [
			{ name: 'Shopping', items: [{ name: 'lemons' }, { name: 'bread' }] },
		],
	})

	await page.goto('/settings/profile/import')
	await waitForHydration(page)
	await page.getByLabel('Select export file').setInputFiles({
		name: 'quartermaster-export.json',
		mimeType: 'application/json',
		buffer: Buffer.from(exportFile),
	})
	await expect(importRow(page, 'Meals')).toHaveText('Meals1')
	await expect(importRow(page, 'Planned Recipes (older file)')).toHaveText(
		'Planned Recipes (older file)2',
	)
	await expect(importRow(page, 'Shopping items')).toHaveText('Shopping items2')

	await page.getByRole('button', { name: 'Import', exact: true }).click()
	await expect(page.getByRole('link', { name: 'View Recipes' })).toBeVisible()
	await expect(importRow(page, 'Meals')).toHaveText('Meals1 imported')
	await expect(importRow(page, 'Planned Recipes (older file)')).toHaveText(
		'Planned Recipes (older file)1 imported1 failed',
	)
	await expect(importRow(page, 'Shopping items')).toHaveText(
		'Shopping items2 imported',
	)
	await expect(
		page.getByText('Imported 5 items. 1 planned Recipe couldn’t be restored.'),
	).toBeVisible()

	const meals = await prisma.meal.findMany({
		where: { mealPlan: { householdId: user.householdId } },
		orderBy: { date: 'asc' },
		select: { date: true, recipeItems: { select: { recipeTitle: true } } },
	})
	expect(meals).toEqual([
		{
			date: new Date(lentils.date),
			recipeItems: [{ recipeTitle: 'Lentil soup' }],
		},
		{
			date: new Date('2026-10-28T00:00:00.000Z'),
			recipeItems: [{ recipeTitle: 'Lentil soup' }],
		},
	])
	expect(
		await prisma.shoppingListItem.count({
			where: { list: { householdId: user.householdId } },
		}),
	).toBe(2)
})
