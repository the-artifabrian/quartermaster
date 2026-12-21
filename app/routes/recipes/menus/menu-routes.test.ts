import { createId } from '@paralleldrive/cuid2'
import { RouterContextProvider } from 'react-router'
import { describe, expect, test } from 'vitest'
import { getSessionExpirationDate } from '#app/utils/auth.server.ts'
import { prisma } from '#app/utils/db.server.ts'
import {
	menuTitleKey,
	ONE_UNNAMED_SECTION_MESSAGE,
} from '#app/utils/menu-validation.ts'
import { createSignedInHousehold, createUser } from '#tests/db-utils.ts'
import { getSessionCookieHeader, BASE_URL } from '#tests/utils.ts'
import { loader as detailLoader } from './$menuId.tsx'
import { action as editAction, loader as editLoader } from './$menuId_.edit.tsx'
import { loader as indexLoader } from './index.tsx'
import { action as newAction } from './new.tsx'
import '#tests/setup/db-setup.ts'

function makeIndexArgs() {
	return {
		params: {},
		context: new RouterContextProvider(),
		pattern: '/recipes/menus',
		url: new URL(`${BASE_URL}/recipes/menus`),
	}
}

function makeNewArgs() {
	return {
		params: {},
		context: new RouterContextProvider(),
		pattern: '/recipes/menus/new',
		url: new URL(`${BASE_URL}/recipes/menus/new`),
	}
}

function makeMenuArgs(menuId: string, suffix = '') {
	return {
		params: { menuId },
		context: new RouterContextProvider(),
		pattern: `/recipes/menus/:menuId${suffix}`,
		url: new URL(`${BASE_URL}/recipes/menus/${menuId}${suffix}`),
	}
}

const setupUser = () => createSignedInHousehold()

async function addHouseholdMember(householdId: string) {
	return prisma.$transaction(async (tx) => {
		const session = await tx.session.create({
			data: {
				expirationDate: getSessionExpirationDate(),
				user: { create: createUser() },
			},
			select: { id: true, userId: true },
		})
		await tx.householdMember.create({
			data: { householdId, userId: session.userId, role: 'member' },
		})
		return { ...session, householdId }
	})
}

async function makeRequest(
	session: { id: string },
	pathname: string,
	formFields?: Record<string, string>,
) {
	const cookie = await getSessionCookieHeader(session)
	if (!formFields) {
		return new Request(`${BASE_URL}${pathname}`, {
			method: 'GET',
			headers: { cookie },
		})
	}
	return new Request(`${BASE_URL}${pathname}`, {
		method: 'POST',
		headers: {
			cookie,
			'Content-Type': 'application/x-www-form-urlencoded',
		},
		body: new URLSearchParams(formFields).toString(),
	})
}

async function createMenu(
	session: { id: string },
	fields: Record<string, string>,
) {
	const request = await makeRequest(session, '/recipes/menus/new', fields)
	return newAction({ request, ...makeNewArgs() })
}

function redirectLocation(response: unknown) {
	expect(response).toBeInstanceOf(Response)
	expect((response as Response).status).toBe(302)
	return (response as Response).headers.get('location')
}

async function createRecipe(
	session: { userId: string },
	householdId: string,
	title: string,
) {
	return prisma.recipe.create({
		data: { title, userId: session.userId, householdId },
		select: { id: true, title: true },
	})
}

async function createMenuWithId(
	session: { id: string; householdId: string },
	title: string,
) {
	redirectLocation(await createMenu(session, { title }))
	return prisma.menu.findFirstOrThrow({
		where: { householdId: session.householdId, titleKey: menuTitleKey(title) },
		select: { id: true },
	})
}

/**
 * Posts an edit. Unless a test adds `loadedSectionIds` and `loadedItemIds`,
 * the post carries no loaded ids, so it runs the fallback for a tab opened
 * before forms sent them: every stored section and card counts as loaded,
 * and whatever the post leaves out is removed.
 */
async function saveMenu(
	session: { id: string },
	menuId: string,
	fields: Record<string, string>,
) {
	const request = await makeRequest(
		session,
		`/recipes/menus/${menuId}/edit`,
		fields,
	)
	return editAction({ request, ...makeMenuArgs(menuId, '/edit') })
}

function menuItems(menuId: string) {
	return prisma.menuItem.findMany({
		where: { section: { menuId } },
		orderBy: [{ section: { order: 'asc' } }, { order: 'asc' }],
	})
}

function menuSections(menuId: string) {
	return prisma.menuSection.findMany({
		where: { menuId },
		orderBy: { order: 'asc' },
		include: { items: { orderBy: { order: 'asc' } } },
	})
}

function unnamedSection(menuId: string) {
	return prisma.menuSection.findFirstOrThrow({
		where: { menuId, name: null },
		select: { id: true },
	})
}

/** Flattens per-section item fields into the form-encoded submission shape. */
function sectionFields(
	index: number,
	section: { id?: string; name?: string },
	items: Array<Record<string, string>> = [],
) {
	const fields: Record<string, string> = {}
	if (section.id != null) fields[`sections[${index}].id`] = section.id
	if (section.name != null) fields[`sections[${index}].name`] = section.name
	items.forEach((item, itemIndex) => {
		for (const [key, value] of Object.entries(item)) {
			fields[`sections[${index}].items[${itemIndex}].${key}`] = value
		}
	})
	return fields
}

/** The common single-section case: items submitted under the unnamed section. */
async function unnamedItemsFields(
	menuId: string,
	items: Array<Record<string, string>>,
) {
	const section = await unnamedSection(menuId)
	return sectionFields(0, { id: section.id }, items)
}

describe('menu create', () => {
	test('creates a menu with a normalized title key and one durable unnamed section', async () => {
		const session = await setupUser()

		const response = await createMenu(session, {
			title: '  Levantine Terrace Dinner ',
			description: 'Hosted dinner on the terrace',
			defaultGuestCount: '6',
		})
		const location = redirectLocation(response)
		expect(location).toMatch(/^\/recipes\/menus\/.+$/)

		const menu = await prisma.menu.findFirstOrThrow({
			where: { householdId: session.householdId },
			include: { sections: true },
		})
		expect(location).toBe(`/recipes/menus/${menu.id}`)
		expect(menu.title).toBe('Levantine Terrace Dinner')
		expect(menu.titleKey).toBe('levantine terrace dinner')
		expect(menu.description).toBe('Hosted dinner on the terrace')
		expect(menu.defaultGuestCount).toBe(6)
		expect(menu.sections).toHaveLength(1)
		expect(menu.sections[0]!.name).toBeNull()
		expect(menu.sections[0]!.order).toBe(0)
	})

	test('title and guest count are optional-field tolerant but validated', async () => {
		const session = await setupUser()

		const missingTitle = (await createMenu(session, { title: '   ' })) as any
		expect(missingTitle.init?.status).toBe(400)

		const badGuests = (await createMenu(session, {
			title: 'Weeknight',
			defaultGuestCount: '0',
		})) as any
		expect(badGuests.init?.status).toBe(400)

		const minimal = await createMenu(session, { title: 'Weeknight' })
		redirectLocation(minimal)
		const menu = await prisma.menu.findFirstOrThrow({
			where: { householdId: session.householdId },
		})
		expect(menu.description).toBeNull()
		expect(menu.defaultGuestCount).toBeNull()
	})

	test('rejects a duplicate title case-insensitively within the household', async () => {
		const session = await setupUser()
		redirectLocation(await createMenu(session, { title: 'Taco Night' }))

		const duplicate = (await createMenu(session, {
			title: '  TACO NIGHT ',
		})) as any
		expect(duplicate.init?.status).toBe(400)
		expect(duplicate.data.result.error.title).toEqual([
			'You already have a Menu with this title',
		])
		expect(
			await prisma.menu.count({ where: { householdId: session.householdId } }),
		).toBe(1)
	})

	test('another household may reuse the same title', async () => {
		const session1 = await setupUser()
		const session2 = await setupUser()
		redirectLocation(await createMenu(session1, { title: 'Taco Night' }))
		redirectLocation(await createMenu(session2, { title: 'Taco Night' }))
		expect(await prisma.menu.count()).toBe(2)
	})

	test('creates a menu with sections, recipes, and notes in one pass', async () => {
		const session = await setupUser()
		const recipe = await createRecipe(
			session,
			session.householdId,
			'Braised Leeks',
		)
		const response = await createMenu(session, {
			title: 'One Pass Dinner',
			...sectionFields(0, { name: 'Mains' }, [
				{
					id: createId(),
					kind: 'recipe',
					recipeId: recipe.id,
					scaleMultiplier: '2',
					note: 'Make ahead',
				},
				{
					id: createId(),
					kind: 'note',
					text: 'Chill white wine',
				},
			]),
		})
		const location = redirectLocation(response)
		const menu = await prisma.menu.findFirstOrThrow({
			where: { householdId: session.householdId, title: 'One Pass Dinner' },
			include: {
				sections: {
					include: { items: { orderBy: { order: 'asc' } } },
				},
			},
		})
		expect(location).toBe(`/recipes/menus/${menu.id}`)
		expect(menu.sections).toHaveLength(1)
		expect(menu.sections[0]!.name).toBe('Mains')
		expect(
			menu.sections[0]!.items.map((item) => [
				item.kind,
				item.recipeId,
				item.scaleMultiplier,
				item.note,
			]),
		).toEqual([
			['recipe', recipe.id, 2, 'Make ahead'],
			['note', null, null, 'Chill white wine'],
		])
	})

	test('rejects a foreign-household recipe when creating a menu', async () => {
		const session = await setupUser()
		const other = await setupUser()
		const foreignRecipe = await createRecipe(
			other,
			other.householdId,
			'Secret Dish',
		)
		const response = (await createMenu(session, {
			title: 'Stolen Menu',
			...sectionFields(0, {}, [
				{
					id: createId(),
					kind: 'recipe',
					recipeId: foreignRecipe.id,
					scaleMultiplier: '1',
				},
			]),
		})) as any
		expect(response.init?.status).toBe(400)
		expect(
			await prisma.menu.count({ where: { householdId: session.householdId } }),
		).toBe(0)
	})
})

describe('menu library and detail', () => {
	test('lists only the household menus, most recently updated first', async () => {
		const session = await setupUser()
		const otherSession = await setupUser()
		redirectLocation(await createMenu(session, { title: 'First' }))
		redirectLocation(await createMenu(session, { title: 'Second' }))
		redirectLocation(await createMenu(otherSession, { title: 'Elsewhere' }))
		// Pin the relative recency — back-to-back creates can share a timestamp
		await prisma.menu.update({
			where: {
				householdId_titleKey: {
					householdId: session.householdId,
					titleKey: 'first',
				},
			},
			data: { updatedAt: new Date(Date.now() - 60_000) },
		})

		const request = await makeRequest(session, '/recipes/menus')
		const result = (await indexLoader({
			request,
			...makeIndexArgs(),
		})) as { menus: Array<{ title: string }> }

		expect(result.menus.map((m) => m.title)).toEqual(['Second', 'First'])
	})

	test('household members share the same menus after reload', async () => {
		const session = await setupUser()
		redirectLocation(await createMenu(session, { title: 'Shared Menu' }))
		const menu = await prisma.menu.findFirstOrThrow({
			where: { householdId: session.householdId },
		})

		const memberSession = await addHouseholdMember(session.householdId)
		const request = await makeRequest(
			memberSession,
			`/recipes/menus/${menu.id}`,
		)
		const result = (await detailLoader({
			request,
			...makeMenuArgs(menu.id),
		})) as { menu: { title: string; sections: Array<{ name: string | null }> } }

		expect(result.menu.title).toBe('Shared Menu')
		expect(result.menu.sections).toEqual([
			expect.objectContaining({ name: null }),
		])
	})

	test('denies another household and 404s on a missing menu', async () => {
		const session = await setupUser()
		const stranger = await setupUser()
		redirectLocation(await createMenu(session, { title: 'Private Menu' }))
		const menu = await prisma.menu.findFirstOrThrow({
			where: { householdId: session.householdId },
		})

		const strangerRequest = await makeRequest(
			stranger,
			`/recipes/menus/${menu.id}`,
		)
		await expect(
			detailLoader({ request: strangerRequest, ...makeMenuArgs(menu.id) }),
		).rejects.toEqual(expect.objectContaining({ status: 403 }))

		const missingRequest = await makeRequest(session, '/recipes/menus/missing')
		await expect(
			detailLoader({ request: missingRequest, ...makeMenuArgs('missing') }),
		).rejects.toEqual(expect.objectContaining({ status: 404 }))
	})
})

describe('menu edit and delete', () => {
	test('saves title, description, and guest count atomically and keeps the unnamed section', async () => {
		const session = await setupUser()
		redirectLocation(
			await createMenu(session, { title: 'Before', description: 'Old' }),
		)
		const menu = await prisma.menu.findFirstOrThrow({
			where: { householdId: session.householdId },
		})

		const request = await makeRequest(
			session,
			`/recipes/menus/${menu.id}/edit`,
			{ title: 'After Ünïcode', defaultGuestCount: '8' },
		)
		const response = await editAction({
			request,
			...makeMenuArgs(menu.id, '/edit'),
		})
		expect(redirectLocation(response)).toBe(`/recipes/menus/${menu.id}`)

		const updated = await prisma.menu.findUniqueOrThrow({
			where: { id: menu.id },
			include: { sections: true },
		})
		expect(updated.title).toBe('After Ünïcode')
		expect(updated.titleKey).toBe('after ünïcode'.normalize('NFKC'))
		expect(updated.description).toBeNull()
		expect(updated.defaultGuestCount).toBe(8)
		expect(updated.sections).toHaveLength(1)
		expect(updated.sections[0]!.name).toBeNull()
	})

	test('renaming onto another menu title reports a field error and changes nothing', async () => {
		const session = await setupUser()
		redirectLocation(await createMenu(session, { title: 'Keep Me' }))
		redirectLocation(await createMenu(session, { title: 'Rename Me' }))
		const target = await prisma.menu.findFirstOrThrow({
			where: { titleKey: 'rename me' },
		})

		const request = await makeRequest(
			session,
			`/recipes/menus/${target.id}/edit`,
			{ title: 'KEEP ME' },
		)
		const result = (await editAction({
			request,
			...makeMenuArgs(target.id, '/edit'),
		})) as any
		expect(result.init?.status).toBe(400)
		expect(result.data.result.error.title).toEqual([
			'You already have a Menu with this title',
		])

		const unchanged = await prisma.menu.findUniqueOrThrow({
			where: { id: target.id },
		})
		expect(unchanged.title).toBe('Rename Me')
	})

	test('delete removes the menu and its sections', async () => {
		const session = await setupUser()
		redirectLocation(await createMenu(session, { title: 'Doomed' }))
		const menu = await prisma.menu.findFirstOrThrow({
			where: { householdId: session.householdId },
		})

		const request = await makeRequest(
			session,
			`/recipes/menus/${menu.id}/edit`,
			{ intent: 'delete' },
		)
		const response = await editAction({
			request,
			...makeMenuArgs(menu.id, '/edit'),
		})
		expect(redirectLocation(response)).toBe('/recipes/menus')

		expect(await prisma.menu.count()).toBe(0)
		expect(await prisma.menuSection.count()).toBe(0)
	})

	test('a metadata-only save keeps working on a menu without items', async () => {
		const session = await setupUser()
		const menu = await createMenuWithId(session, 'Just Words')

		const response = await saveMenu(session, menu.id, {
			title: 'Just Words',
			description: 'Nothing composed yet',
		})
		expect(redirectLocation(response)).toBe(`/recipes/menus/${menu.id}`)
		expect(await menuItems(menu.id)).toEqual([])
	})

	test('edit routes enforce household access', async () => {
		const session = await setupUser()
		const stranger = await setupUser()
		redirectLocation(await createMenu(session, { title: 'Guarded' }))
		const menu = await prisma.menu.findFirstOrThrow({
			where: { householdId: session.householdId },
		})

		const loaderRequest = await makeRequest(
			stranger,
			`/recipes/menus/${menu.id}/edit`,
		)
		await expect(
			editLoader({ request: loaderRequest, ...makeMenuArgs(menu.id, '/edit') }),
		).rejects.toEqual(expect.objectContaining({ status: 403 }))

		const deleteRequest = await makeRequest(
			stranger,
			`/recipes/menus/${menu.id}/edit`,
			{ intent: 'delete' },
		)
		await expect(
			editAction({ request: deleteRequest, ...makeMenuArgs(menu.id, '/edit') }),
		).rejects.toEqual(expect.objectContaining({ status: 403 }))
		expect(await prisma.menu.count()).toBe(1)
	})
})

describe('menu recipe items', () => {
	test('adds picked recipes with frozen titles, stable order, and independent multipliers', async () => {
		const session = await setupUser()
		const menu = await createMenuWithId(session, 'Terrace Dinner')
		const hummus = await createRecipe(session, session.householdId, 'Hummus')
		const pita = await createRecipe(session, session.householdId, 'Pita')

		const response = await saveMenu(session, menu.id, {
			title: 'Terrace Dinner',
			...(await unnamedItemsFields(menu.id, [
				{ recipeId: hummus.id, scaleMultiplier: '1' },
				{ recipeId: pita.id, scaleMultiplier: '2.5', note: 'Two oven batches' },
			])),
		})
		expect(redirectLocation(response)).toBe(`/recipes/menus/${menu.id}`)

		const items = await menuItems(menu.id)
		expect(items).toHaveLength(2)
		expect(items[0]).toMatchObject({
			kind: 'recipe',
			order: 0,
			recipeId: hummus.id,
			recipeTitle: 'Hummus',
			scaleMultiplier: 1,
			note: null,
		})
		expect(items[1]).toMatchObject({
			kind: 'recipe',
			order: 1,
			recipeId: pita.id,
			recipeTitle: 'Pita',
			scaleMultiplier: 2.5,
			note: 'Two oven batches',
		})

		// A household member reopening the menu sees the same composition
		const memberSession = await addHouseholdMember(session.householdId)
		const request = await makeRequest(
			memberSession,
			`/recipes/menus/${menu.id}`,
		)
		const result = (await detailLoader({
			request,
			...makeMenuArgs(menu.id),
		})) as {
			menu: {
				sections: Array<{
					items: Array<{ recipe: { title: string } | null }>
				}>
			}
		}
		expect(result.menu.sections[0]!.items.map((i) => i.recipe?.title)).toEqual([
			'Hummus',
			'Pita',
		])
	})

	test('accepts a comma decimal multiplier', async () => {
		const session = await setupUser()
		const menu = await createMenuWithId(session, 'Comma Locale')
		const recipe = await createRecipe(session, session.householdId, 'Ciorbă')

		redirectLocation(
			await saveMenu(session, menu.id, {
				title: 'Comma Locale',
				...(await unnamedItemsFields(menu.id, [
					{ recipeId: recipe.id, scaleMultiplier: '1,5' },
				])),
			}),
		)
		const items = await menuItems(menu.id)
		expect(items[0]!.scaleMultiplier).toBe(1.5)
	})

	test('rejects non-positive, malformed, and oversized multipliers', async () => {
		const session = await setupUser()
		const menu = await createMenuWithId(session, 'Strict Numbers')
		const recipe = await createRecipe(session, session.householdId, 'Falafel')

		for (const bad of ['0', '-1', 'abc', '101', '1.234']) {
			const result = (await saveMenu(session, menu.id, {
				title: 'Strict Numbers',
				...(await unnamedItemsFields(menu.id, [
					{ recipeId: recipe.id, scaleMultiplier: bad },
				])),
			})) as any
			expect(result.init?.status, `multiplier ${bad}`).toBe(400)
		}
		expect(await menuItems(menu.id)).toEqual([])
	})

	test('retains repeated Recipe cards with their own quantities', async () => {
		const session = await setupUser()
		const menu = await createMenuWithId(session, 'No Doubles')
		const recipe = await createRecipe(session, session.householdId, 'Tabbouleh')

		const result = (await saveMenu(session, menu.id, {
			title: 'No Doubles',
			...(await unnamedItemsFields(menu.id, [
				{ recipeId: recipe.id, scaleMultiplier: '1' },
				{ recipeId: recipe.id, scaleMultiplier: '2' },
			])),
		})) as any
		redirectLocation(result)
		expect(
			(await menuItems(menu.id)).map((item) => [
				item.recipeId,
				item.scaleMultiplier,
			]),
		).toEqual([
			[recipe.id, 1],
			[recipe.id, 2],
		])
	})

	test('rejects a recipe from another household', async () => {
		const session = await setupUser()
		const stranger = await setupUser()
		const menu = await createMenuWithId(session, 'Boundaries')
		const foreign = await createRecipe(stranger, stranger.householdId, 'Theirs')

		const result = (await saveMenu(session, menu.id, {
			title: 'Boundaries',
			...(await unnamedItemsFields(menu.id, [
				{ recipeId: foreign.id, scaleMultiplier: '1' },
			])),
		})) as any
		expect(result.init?.status).toBe(400)
		expect(result.data.result.error['']).toEqual([
			'That Recipe isn’t in your Recipes any more',
		])
		expect(await menuItems(menu.id)).toEqual([])
	})

	test('a card id from another Menu saves nothing there', async () => {
		const session = await setupUser()
		const menuA = await createMenuWithId(session, 'Menu A')
		const menuB = await createMenuWithId(session, 'Menu B')
		const recipe = await createRecipe(session, session.householdId, 'Kebab')
		redirectLocation(
			await saveMenu(session, menuB.id, {
				title: 'Menu B',
				...(await unnamedItemsFields(menuB.id, [
					{ recipeId: recipe.id, scaleMultiplier: '1' },
				])),
			}),
		)
		const [foreignItem] = await menuItems(menuB.id)

		redirectLocation(
			await saveMenu(session, menuA.id, {
				title: 'Menu A',
				...(await unnamedItemsFields(menuA.id, [
					{ id: foreignItem!.id, recipeId: recipe.id, scaleMultiplier: '3' },
				])),
			}),
		)
		const untouched = await menuItems(menuB.id)
		expect(untouched).toHaveLength(1)
		expect(untouched[0]).toMatchObject({
			id: foreignItem!.id,
			scaleMultiplier: 1,
		})
		// Menu A gets a card of its own, as for any card it doesn't have.
		const [own] = await menuItems(menuA.id)
		expect(own).toMatchObject({ recipeId: recipe.id, scaleMultiplier: 3 })
		expect(own!.id).not.toBe(foreignItem!.id)
	})

	test('updates, reorders, and removes items in one atomic save', async () => {
		const session = await setupUser()
		const menu = await createMenuWithId(session, 'Rework')
		const a = await createRecipe(session, session.householdId, 'A Salad')
		const b = await createRecipe(session, session.householdId, 'B Stew')
		const c = await createRecipe(session, session.householdId, 'C Bread')
		redirectLocation(
			await saveMenu(session, menu.id, {
				title: 'Rework',
				...(await unnamedItemsFields(menu.id, [
					{ recipeId: a.id, scaleMultiplier: '1' },
					{ recipeId: b.id, scaleMultiplier: '1' },
					{ recipeId: c.id, scaleMultiplier: '1' },
				])),
			}),
		)
		const before = await menuItems(menu.id)

		// Reverse C and A, drop B, retune C
		redirectLocation(
			await saveMenu(session, menu.id, {
				title: 'Rework',
				...(await unnamedItemsFields(menu.id, [
					{
						id: before[2]!.id,
						recipeId: c.id,
						scaleMultiplier: '3',
						note: 'Triple batch',
					},
					{ id: before[0]!.id, recipeId: a.id, scaleMultiplier: '0.5' },
				])),
			}),
		)

		const after = await menuItems(menu.id)
		expect(after).toHaveLength(2)
		expect(after[0]).toMatchObject({
			id: before[2]!.id,
			order: 0,
			recipeId: c.id,
			scaleMultiplier: 3,
			note: 'Triple batch',
		})
		expect(after[1]).toMatchObject({
			id: before[0]!.id,
			order: 1,
			recipeId: a.id,
			scaleMultiplier: 0.5,
			note: null,
		})
	})

	test('a rejected save changes nothing — menu fields and items are atomic', async () => {
		const session = await setupUser()
		await createMenuWithId(session, 'Taken Title')
		const menu = await createMenuWithId(session, 'Mine')
		const a = await createRecipe(session, session.householdId, 'Aioli')
		const b = await createRecipe(session, session.householdId, 'Bruschetta')
		redirectLocation(
			await saveMenu(session, menu.id, {
				title: 'Mine',
				...(await unnamedItemsFields(menu.id, [
					{ recipeId: a.id, scaleMultiplier: '1' },
				])),
			}),
		)
		const [item] = await menuItems(menu.id)

		// Rename onto a taken title while also editing and adding items
		const result = (await saveMenu(session, menu.id, {
			title: 'TAKEN TITLE',
			...(await unnamedItemsFields(menu.id, [
				{ id: item!.id, recipeId: a.id, scaleMultiplier: '4' },
				{ recipeId: b.id, scaleMultiplier: '1' },
			])),
		})) as any
		expect(result.init?.status).toBe(400)
		expect(result.data.result.error.title).toEqual([
			'You already have a Menu with this title',
		])

		const unchanged = await menuItems(menu.id)
		expect(unchanged).toHaveLength(1)
		expect(unchanged[0]!.scaleMultiplier).toBe(1)
		expect(
			await prisma.menu.findUniqueOrThrow({
				where: { id: menu.id },
				select: { title: true },
			}),
		).toEqual({ title: 'Mine' })
	})

	test('a missing card survives an unrelated save and is replaced or removed only explicitly', async () => {
		const session = await setupUser()
		const menu = await createMenuWithId(session, 'Recovery')
		const doomed = await createRecipe(session, session.householdId, 'Old Star')
		const substitute = await createRecipe(
			session,
			session.householdId,
			'New Star',
		)
		redirectLocation(
			await saveMenu(session, menu.id, {
				title: 'Recovery',
				...(await unnamedItemsFields(menu.id, [
					{ recipeId: doomed.id, scaleMultiplier: '2' },
				])),
			}),
		)
		const [item] = await menuItems(menu.id)
		await prisma.recipe.delete({ where: { id: doomed.id } })

		// Unrelated save keeps the missing card as-is (empty recipeId ≠ unlink)
		redirectLocation(
			await saveMenu(session, menu.id, {
				title: 'Recovery',
				description: 'Still hosting',
				...(await unnamedItemsFields(menu.id, [
					{ id: item!.id, recipeId: '', scaleMultiplier: '2' },
				])),
			}),
		)
		let items = await menuItems(menu.id)
		expect(items[0]).toMatchObject({
			id: item!.id,
			recipeId: null,
			recipeTitle: 'Old Star',
			scaleMultiplier: 2,
		})

		// Explicit replacement re-freezes the title and keeps the multiplier
		redirectLocation(
			await saveMenu(session, menu.id, {
				title: 'Recovery',
				...(await unnamedItemsFields(menu.id, [
					{ id: item!.id, recipeId: substitute.id, scaleMultiplier: '2' },
				])),
			}),
		)
		items = await menuItems(menu.id)
		expect(items[0]).toMatchObject({
			id: item!.id,
			recipeId: substitute.id,
			recipeTitle: 'New Star',
			scaleMultiplier: 2,
		})

		// Explicit removal deletes the card
		redirectLocation(await saveMenu(session, menu.id, { title: 'Recovery' }))
		expect(await menuItems(menu.id)).toEqual([])
	})

	test('the edit loader returns ordered sections and household recipes for the builder', async () => {
		const session = await setupUser()
		const menu = await createMenuWithId(session, 'Builder Data')
		const recipe = await createRecipe(session, session.householdId, 'Shakshuka')
		const stranger = await setupUser()
		await createRecipe(stranger, stranger.householdId, 'Not Yours')
		redirectLocation(
			await saveMenu(session, menu.id, {
				title: 'Builder Data',
				...(await unnamedItemsFields(menu.id, [
					{ recipeId: recipe.id, scaleMultiplier: '1.25' },
				])),
			}),
		)

		const request = await makeRequest(session, `/recipes/menus/${menu.id}/edit`)
		const result = (await editLoader({
			request,
			...makeMenuArgs(menu.id, '/edit'),
		})) as {
			sections: Array<{
				name: string | null
				items: Array<{ recipeId: string | null; scaleMultiplier: number }>
			}>
			recipes: Array<{ title: string }>
		}
		expect(result.sections).toEqual([
			expect.objectContaining({
				name: null,
				items: [
					expect.objectContaining({
						recipeId: recipe.id,
						scaleMultiplier: 1.25,
					}),
				],
			}),
		])
		expect(result.recipes.map((r) => r.title)).toEqual(['Shakshuka'])
	})
})

describe('menu sections and ordering', () => {
	/** A menu with Hummus in the unnamed section and a 'Dessert' section
	 * holding Baklava then Knafeh — the base for most section tests. */
	async function setupSectionedMenu() {
		const session = await setupUser()
		const menu = await createMenuWithId(session, 'Feast')
		const hummus = await createRecipe(session, session.householdId, 'Hummus')
		const baklava = await createRecipe(session, session.householdId, 'Baklava')
		const knafeh = await createRecipe(session, session.householdId, 'Knafeh')
		const unnamed = await unnamedSection(menu.id)
		redirectLocation(
			await saveMenu(session, menu.id, {
				title: 'Feast',
				...sectionFields(0, { id: unnamed.id }, [
					{ recipeId: hummus.id, scaleMultiplier: '1' },
				]),
				...sectionFields(1, { name: 'Dessert' }, [
					{ recipeId: baklava.id, scaleMultiplier: '1' },
					{ recipeId: knafeh.id, scaleMultiplier: '2' },
				]),
			}),
		)
		return { session, menu, hummus, baklava, knafeh, unnamed }
	}

	test('reorders sections and items within a section in one save', async () => {
		const { session, menu, hummus, baklava, knafeh, unnamed } =
			await setupSectionedMenu()
		const before = await menuSections(menu.id)
		const dessert = before[1]!
		const [baklavaItem, knafehItem] = dessert.items
		const [hummusItem] = before[0]!.items

		// Dessert first with its items reversed; the unnamed section moves last
		redirectLocation(
			await saveMenu(session, menu.id, {
				title: 'Feast',
				...sectionFields(0, { id: dessert.id, name: 'Dessert' }, [
					{ id: knafehItem!.id, recipeId: knafeh.id, scaleMultiplier: '2' },
					{ id: baklavaItem!.id, recipeId: baklava.id, scaleMultiplier: '1' },
				]),
				...sectionFields(1, { id: unnamed.id }, [
					{ id: hummusItem!.id, recipeId: hummus.id, scaleMultiplier: '1' },
				]),
			}),
		)

		const after = await menuSections(menu.id)
		expect(after.map((s) => s.name)).toEqual(['Dessert', null])
		expect(after[0]!.items.map((i) => i.recipeTitle)).toEqual([
			'Knafeh',
			'Baklava',
		])
		expect(after[1]!.items.map((i) => i.recipeTitle)).toEqual(['Hummus'])
	})

	test('moves an item to another section explicitly', async () => {
		const { session, menu, hummus, baklava, knafeh, unnamed } =
			await setupSectionedMenu()
		const before = await menuSections(menu.id)
		const dessert = before[1]!
		const [baklavaItem, knafehItem] = dessert.items
		const [hummusItem] = before[0]!.items

		// Baklava leaves Dessert for the unnamed section
		redirectLocation(
			await saveMenu(session, menu.id, {
				title: 'Feast',
				...sectionFields(0, { id: unnamed.id }, [
					{ id: hummusItem!.id, recipeId: hummus.id, scaleMultiplier: '1' },
					{ id: baklavaItem!.id, recipeId: baklava.id, scaleMultiplier: '1' },
				]),
				...sectionFields(1, { id: dessert.id, name: 'Dessert' }, [
					{ id: knafehItem!.id, recipeId: knafeh.id, scaleMultiplier: '2' },
				]),
			}),
		)

		const after = await menuSections(menu.id)
		expect(after[0]!.items.map((i) => i.recipeTitle)).toEqual([
			'Hummus',
			'Baklava',
		])
		expect(after[1]!.items.map((i) => i.recipeTitle)).toEqual(['Knafeh'])
		const moved = after[0]!.items[1]!
		expect(moved.id).toBe(baklavaItem!.id)
		expect(moved.sectionId).toBe(unnamed.id)
	})

	test('renames a custom section', async () => {
		const { session, menu, hummus, baklava, knafeh, unnamed } =
			await setupSectionedMenu()
		const before = await menuSections(menu.id)
		const dessert = before[1]!
		const [baklavaItem, knafehItem] = dessert.items
		const [hummusItem] = before[0]!.items

		redirectLocation(
			await saveMenu(session, menu.id, {
				title: 'Feast',
				...sectionFields(0, { id: unnamed.id }, [
					{ id: hummusItem!.id, recipeId: hummus.id, scaleMultiplier: '1' },
				]),
				...sectionFields(1, { id: dessert.id, name: 'Sweets' }, [
					{ id: baklavaItem!.id, recipeId: baklava.id, scaleMultiplier: '1' },
					{ id: knafehItem!.id, recipeId: knafeh.id, scaleMultiplier: '2' },
				]),
			}),
		)

		const after = await menuSections(menu.id)
		expect(after.map((s) => s.name)).toEqual([null, 'Sweets'])
	})

	test('removing a non-empty custom section moves its items to the unnamed section', async () => {
		const { session, menu, hummus, baklava, knafeh, unnamed } =
			await setupSectionedMenu()
		const before = await menuSections(menu.id)
		const [baklavaItem, knafehItem] = before[1]!.items
		const [hummusItem] = before[0]!.items

		// The builder submits the removed section's items under the unnamed one
		redirectLocation(
			await saveMenu(session, menu.id, {
				title: 'Feast',
				...sectionFields(0, { id: unnamed.id }, [
					{ id: hummusItem!.id, recipeId: hummus.id, scaleMultiplier: '1' },
					{ id: baklavaItem!.id, recipeId: baklava.id, scaleMultiplier: '1' },
					{ id: knafehItem!.id, recipeId: knafeh.id, scaleMultiplier: '2' },
				]),
			}),
		)

		const after = await menuSections(menu.id)
		expect(after).toHaveLength(1)
		expect(after[0]!.name).toBeNull()
		expect(after[0]!.items.map((i) => i.recipeTitle)).toEqual([
			'Hummus',
			'Baklava',
			'Knafeh',
		])
		// The items themselves survived — same rows, new home
		expect(after[0]!.items.map((i) => i.id)).toContain(knafehItem!.id)
	})

	test('leaving out a custom section and its items deletes both', async () => {
		const { session, menu, hummus, unnamed } = await setupSectionedMenu()
		const [hummusItem] = (await menuSections(menu.id))[0]!.items

		redirectLocation(
			await saveMenu(session, menu.id, {
				title: 'Feast',
				...sectionFields(0, { id: unnamed.id }, [
					{ id: hummusItem!.id, recipeId: hummus.id, scaleMultiplier: '1' },
				]),
			}),
		)

		const after = await menuSections(menu.id)
		expect(after).toHaveLength(1)
		expect(await menuItems(menu.id)).toHaveLength(1)
	})

	test('the unnamed section renames in place and can be removed like any other', async () => {
		const { session, menu, hummus, baklava, knafeh, unnamed } =
			await setupSectionedMenu()
		const before = await menuSections(menu.id)
		const dessert = before[1]!
		const [baklavaItem, knafehItem] = dessert.items
		const [hummusItem] = before[0]!.items

		// Naming the unnamed section simply makes it a named section
		redirectLocation(
			await saveMenu(session, menu.id, {
				title: 'Feast',
				...sectionFields(0, { id: unnamed.id, name: 'Starters' }, [
					{ id: hummusItem!.id, recipeId: hummus.id, scaleMultiplier: '1' },
				]),
				...sectionFields(1, { id: dessert.id, name: 'Dessert' }, [
					{ id: baklavaItem!.id, recipeId: baklava.id, scaleMultiplier: '1' },
					{ id: knafehItem!.id, recipeId: knafeh.id, scaleMultiplier: '2' },
				]),
			}),
		)
		expect((await menuSections(menu.id)).map((s) => s.name)).toEqual([
			'Starters',
			'Dessert',
		])

		// Leaving it out removes it, as for any section the form loaded.
		redirectLocation(
			await saveMenu(session, menu.id, {
				title: 'Feast',
				...sectionFields(0, { id: dessert.id, name: 'Dessert' }, [
					{ id: baklavaItem!.id, recipeId: baklava.id, scaleMultiplier: '1' },
				]),
			}),
		)
		const after = await menuSections(menu.id)
		expect(after.map((s) => s.name)).toEqual(['Dessert'])
		expect(await menuItems(menu.id)).toHaveLength(1)
	})

	test('a section id from another Menu saves a new section here; a repeated id is refused', async () => {
		const session = await setupUser()
		const menuA = await createMenuWithId(session, 'Menu A')
		const menuB = await createMenuWithId(session, 'Menu B')
		const unnamedA = await unnamedSection(menuA.id)
		const unnamedB = await unnamedSection(menuB.id)

		redirectLocation(
			await saveMenu(session, menuA.id, {
				title: 'Menu A',
				...sectionFields(0, { id: unnamedA.id }),
				...sectionFields(1, { id: unnamedB.id, name: 'Forged' }),
			}),
		)
		const sectionsA = await menuSections(menuA.id)
		expect(sectionsA.map((section) => section.name)).toEqual([null, 'Forged'])
		expect(sectionsA[1]!.id).not.toBe(unnamedB.id)
		const sectionsB = await menuSections(menuB.id)
		expect(sectionsB).toHaveLength(1)
		expect(sectionsB[0]).toMatchObject({ id: unnamedB.id, name: null })

		await expect(
			saveMenu(session, menuA.id, {
				title: 'Menu A',
				...sectionFields(0, { id: unnamedA.id }),
				...sectionFields(1, { id: unnamedA.id, name: 'Twice' }),
			}),
		).rejects.toEqual(expect.objectContaining({ status: 400 }))
	})

	test('a section may lose its name and become the headingless one', async () => {
		const { session, menu, hummus, baklava, knafeh, unnamed } =
			await setupSectionedMenu()
		const before = await menuSections(menu.id)
		const dessert = before[1]!
		const [baklavaItem, knafehItem] = dessert.items
		const [hummusItem] = before[0]!.items

		// Roles swap in one save: the unnamed section gains a name, Dessert
		// loses its — food stays put throughout.
		redirectLocation(
			await saveMenu(session, menu.id, {
				title: 'Feast',
				...sectionFields(0, { id: unnamed.id, name: 'Starters' }, [
					{ id: hummusItem!.id, recipeId: hummus.id, scaleMultiplier: '1' },
				]),
				...sectionFields(1, { id: dessert.id }, [
					{ id: baklavaItem!.id, recipeId: baklava.id, scaleMultiplier: '1' },
					{ id: knafehItem!.id, recipeId: knafeh.id, scaleMultiplier: '2' },
				]),
			}),
		)
		const after = await menuSections(menu.id)
		expect(after.map((s) => s.name)).toEqual(['Starters', null])
		expect(after[1]!.items.map((i) => i.recipeTitle)).toEqual([
			'Baklava',
			'Knafeh',
		])
	})

	test('at most one section can go without a name', async () => {
		const { session, menu, unnamed } = await setupSectionedMenu()
		const dessert = (await menuSections(menu.id))[1]!

		// Clearing Dessert while the unnamed section stays blank
		const cleared = (await saveMenu(session, menu.id, {
			title: 'Feast',
			...sectionFields(0, { id: unnamed.id }),
			...sectionFields(1, { id: dessert.id }),
		})) as any
		expect(cleared.init?.status).toBe(400)
		expect(cleared.data.result.error['sections[1].name']).toEqual([
			ONE_UNNAMED_SECTION_MESSAGE,
		])

		// A whitespace-only name is a blank name, not a loophole
		const whitespace = (await saveMenu(session, menu.id, {
			title: 'Feast',
			...sectionFields(0, { id: unnamed.id }),
			...sectionFields(1, { id: dessert.id, name: '   ' }),
		})) as any
		expect(whitespace.init?.status).toBe(400)
		expect(whitespace.data.result.error['sections[1].name']).toEqual([
			ONE_UNNAMED_SECTION_MESSAGE,
		])
		expect((await menuSections(menu.id))[1]!.name).toBe('Dessert')
	})

	test('rejects an item id submitted under two sections at once', async () => {
		const { session, menu, hummus, unnamed } = await setupSectionedMenu()
		const before = await menuSections(menu.id)
		const dessert = before[1]!
		const [hummusItem] = before[0]!.items

		await expect(
			saveMenu(session, menu.id, {
				title: 'Feast',
				...sectionFields(0, { id: unnamed.id }, [
					{ id: hummusItem!.id, recipeId: hummus.id, scaleMultiplier: '1' },
				]),
				...sectionFields(1, { id: dessert.id, name: 'Dessert' }, [
					{ id: hummusItem!.id, recipeId: hummus.id, scaleMultiplier: '1' },
				]),
			}),
		).rejects.toEqual(expect.objectContaining({ status: 400 }))
	})

	test('repeated Recipes retain each position across sections', async () => {
		const { session, menu, hummus, unnamed } = await setupSectionedMenu()
		const before = await menuSections(menu.id)
		const dessert = before[1]!
		const [hummusItem] = before[0]!.items

		const result = (await saveMenu(session, menu.id, {
			title: 'Feast',
			...sectionFields(0, { id: unnamed.id }, [
				{ id: hummusItem!.id, recipeId: hummus.id, scaleMultiplier: '1' },
			]),
			...sectionFields(1, { id: dessert.id, name: 'Dessert' }, [
				{ recipeId: hummus.id, scaleMultiplier: '1' },
			]),
		})) as any
		redirectLocation(result)
		expect((await menuItems(menu.id)).map((item) => item.recipeId)).toEqual([
			hummus.id,
			hummus.id,
		])
	})
})

describe('menu edit keeps changes made while the form was open', () => {
	/** The ids the edit form loaded, which it posts back with the save. */
	async function loadedIds(menuId: string) {
		const sections = await menuSections(menuId)
		return {
			loadedSectionIds: JSON.stringify(sections.map((section) => section.id)),
			loadedItemIds: JSON.stringify(
				sections.flatMap((section) => section.items.map((item) => item.id)),
			),
		}
	}

	async function menuWithCards(titles: string[]) {
		const session = await setupUser()
		const menu = await createMenuWithId(session, 'Sunday lunch')
		const recipes = []
		for (const title of titles) {
			recipes.push(await createRecipe(session, session.householdId, title))
		}
		redirectLocation(
			await saveMenu(session, menu.id, {
				title: 'Sunday lunch',
				...(await unnamedItemsFields(
					menu.id,
					recipes.map((recipe) => ({
						recipeId: recipe.id,
						scaleMultiplier: '1',
					})),
				)),
			}),
		)
		const unnamed = await unnamedSection(menu.id)
		return { session, menu, recipes, unnamed, cards: await menuItems(menu.id) }
	}

	test('a card another member added while the form was open survives the save', async () => {
		const { session, menu, recipes, unnamed, cards } = await menuWithCards([
			'Roast chicken',
			'Potatoes',
		])
		const loaded = await loadedIds(menu.id)
		const member = await addHouseholdMember(session.householdId)
		const salad = await createRecipe(member, session.householdId, 'Salad')
		const added = await prisma.menuItem.create({
			data: {
				kind: 'recipe',
				order: 2,
				sectionId: unnamed.id,
				recipeId: salad.id,
				recipeTitle: salad.title,
				scaleMultiplier: 1,
			},
		})

		// The editor removes Potatoes and adds a note of their own.
		redirectLocation(
			await saveMenu(session, menu.id, {
				title: 'Sunday lunch',
				...loaded,
				...sectionFields(0, { id: unnamed.id }, [
					{
						id: cards[0]!.id,
						recipeId: recipes[0]!.id,
						scaleMultiplier: '2',
					},
					{ kind: 'note', text: 'Gravy' },
				]),
			}),
		)

		const after = await menuItems(menu.id)
		expect(after.map((item) => [item.id, item.order])).toEqual([
			[cards[0]!.id, 0],
			[expect.any(String), 1],
			[added.id, 2],
		])
		expect(after[0]!.scaleMultiplier).toBe(2)
		expect(after[1]!.note).toBe('Gravy')
		expect(await prisma.menuItem.count({ where: { id: cards[1]!.id } })).toBe(0)
	})

	test('a section another member added meanwhile stays with its cards, after the saved ones', async () => {
		const { session, menu, recipes, unnamed, cards } = await menuWithCards([
			'Roast chicken',
		])
		const loaded = await loadedIds(menu.id)
		const dessert = await prisma.menuSection.create({
			data: {
				menuId: menu.id,
				name: 'Dessert',
				order: 1,
				items: { create: { kind: 'note', order: 0, note: 'Ice cream' } },
			},
		})

		redirectLocation(
			await saveMenu(session, menu.id, {
				title: 'Sunday lunch',
				...loaded,
				...sectionFields(0, { name: 'Starters' }, [
					{ kind: 'note', text: 'Soup' },
				]),
				...sectionFields(1, { id: unnamed.id }, [
					{
						id: cards[0]!.id,
						recipeId: recipes[0]!.id,
						scaleMultiplier: '1',
					},
				]),
			}),
		)

		const sections = await menuSections(menu.id)
		expect(sections.map((section) => [section.name, section.order])).toEqual([
			['Starters', 0],
			[null, 1],
			['Dessert', 2],
		])
		expect(sections[2]!.id).toBe(dessert.id)
		expect(sections[2]!.items.map((item) => item.note)).toEqual(['Ice cream'])
	})

	test('a card added meanwhile to a section the editor removed moves to the end of the first section', async () => {
		const session = await setupUser()
		const menu = await createMenuWithId(session, 'Picnic')
		const unnamed = await unnamedSection(menu.id)
		redirectLocation(
			await saveMenu(session, menu.id, {
				title: 'Picnic',
				...sectionFields(0, { name: 'Drinks' }, [
					{ kind: 'note', text: 'Lemonade' },
				]),
				...sectionFields(1, { id: unnamed.id }, [
					{ kind: 'note', text: 'Sandwiches' },
				]),
			}),
		)
		const [drinks, main] = await menuSections(menu.id)
		const loaded = await loadedIds(menu.id)
		const added = await prisma.menuItem.create({
			data: { kind: 'note', order: 1, sectionId: drinks!.id, note: 'Iced tea' },
		})

		// The editor removes Drinks with the card they saw in it.
		redirectLocation(
			await saveMenu(session, menu.id, {
				title: 'Picnic',
				...loaded,
				...sectionFields(0, { id: unnamed.id }, [
					{ id: main!.items[0]!.id, kind: 'note', text: 'Sandwiches' },
				]),
			}),
		)

		const sections = await menuSections(menu.id)
		expect(sections.map((section) => section.id)).toEqual([unnamed.id])
		expect(sections[0]!.items.map((item) => [item.id, item.order])).toEqual([
			[main!.items[0]!.id, 0],
			[added.id, 1],
		])
		// The next edit of the Menu saves as usual.
		redirectLocation(
			await saveMenu(session, menu.id, {
				title: 'Picnic',
				...(await loadedIds(menu.id)),
				...sectionFields(0, { id: unnamed.id }, [
					{ id: main!.items[0]!.id, kind: 'note', text: 'Sandwiches' },
					{ id: added.id, kind: 'note', text: 'Iced tea' },
				]),
			}),
		)
	})

	test('a missing card another member removed meanwhile stays removed', async () => {
		const { session, menu, recipes, unnamed, cards } = await menuWithCards([
			'Roast chicken',
			'Old trifle',
		])
		// Its Recipe was deleted, so the card shows as missing.
		await prisma.recipe.delete({ where: { id: recipes[1]!.id } })
		const loaded = await loadedIds(menu.id)
		await prisma.menuItem.delete({ where: { id: cards[1]!.id } })

		redirectLocation(
			await saveMenu(session, menu.id, {
				title: 'Sunday lunch',
				...loaded,
				...sectionFields(0, { id: unnamed.id }, [
					{
						id: cards[0]!.id,
						recipeId: recipes[0]!.id,
						scaleMultiplier: '1',
					},
					{ id: cards[1]!.id, scaleMultiplier: '2' },
				]),
			}),
		)

		const after = await menuItems(menu.id)
		expect(after.map((item) => item.id)).toEqual([cards[0]!.id])
	})

	test('a card and section added, then removed before the Save is replayed, go', async () => {
		const { session, menu, recipes, unnamed, cards } = await menuWithCards([
			'Roast chicken',
		])
		const loaded = await loadedIds(menu.id)
		const sectionId = createId()
		const noteId = createId()
		const createdRowIds = JSON.stringify([sectionId, noteId])
		const kept = sectionFields(0, { id: unnamed.id }, [
			{ id: cards[0]!.id, recipeId: recipes[0]!.id, scaleMultiplier: '1' },
		])

		// The first Save lands but its answer is lost.
		redirectLocation(
			await saveMenu(session, menu.id, {
				title: 'Sunday lunch',
				...loaded,
				createdRowIds,
				...kept,
				...sectionFields(1, { id: sectionId, name: 'Dessert' }, [
					{ id: noteId, kind: 'note', text: 'Ice cream' },
				]),
			}),
		)
		// The editor takes the section out again and saves.
		redirectLocation(
			await saveMenu(session, menu.id, {
				title: 'Sunday lunch',
				...loaded,
				createdRowIds,
				...kept,
			}),
		)

		const sections = await menuSections(menu.id)
		expect(sections.map((section) => section.id)).toEqual([unnamed.id])
		expect(sections[0]!.items.map((item) => item.id)).toEqual([cards[0]!.id])
	})

	test('the same Save posted twice adds each new card and section once', async () => {
		const { session, menu, recipes, unnamed, cards } = await menuWithCards([
			'Roast chicken',
		])
		const loaded = await loadedIds(menu.id)
		const potatoes = await createRecipe(
			session,
			session.householdId,
			'Potatoes',
		)
		// The form gives a card or section its id when it is added.
		const body = {
			title: 'Sunday lunch',
			...loaded,
			...sectionFields(0, { id: unnamed.id }, [
				{
					id: cards[0]!.id,
					recipeId: recipes[0]!.id,
					scaleMultiplier: '1',
				},
				{ id: createId(), recipeId: potatoes.id, scaleMultiplier: '1' },
			]),
			...sectionFields(1, { id: createId(), name: 'Dessert' }, [
				{ id: createId(), kind: 'note', text: 'Ice cream' },
			]),
		}

		redirectLocation(await saveMenu(session, menu.id, body))
		const first = await menuSections(menu.id)
		redirectLocation(await saveMenu(session, menu.id, body))

		const second = await menuSections(menu.id)
		expect(second).toEqual(
			first.map((section) => ({
				...section,
				updatedAt: expect.any(Date),
				items: section.items.map((item) => ({
					...item,
					updatedAt: expect.any(Date),
				})),
			})),
		)
		expect(second.map((section) => section.name)).toEqual([null, 'Dessert'])
		expect(second[0]!.items.map((item) => item.recipeTitle)).toEqual([
			'Roast chicken',
			'Potatoes',
		])
		expect(second[0]!.items[1]!.id).toBe(
			body['sections[0].items[1].id' as keyof typeof body],
		)
		expect(second[1]!.id).toBe(body['sections[1].id' as keyof typeof body])
	})

	test('a section the editor loaded and removed goes, with the cards they saw in it', async () => {
		const session = await setupUser()
		const menu = await createMenuWithId(session, 'Picnic')
		const unnamed = await unnamedSection(menu.id)
		redirectLocation(
			await saveMenu(session, menu.id, {
				title: 'Picnic',
				...sectionFields(0, { id: unnamed.id }, [
					{ kind: 'note', text: 'Sandwiches' },
				]),
				...sectionFields(1, { name: 'Drinks' }, [
					{ kind: 'note', text: 'Lemonade' },
				]),
			}),
		)
		const [main, drinks] = await menuSections(menu.id)

		redirectLocation(
			await saveMenu(session, menu.id, {
				title: 'Picnic',
				...(await loadedIds(menu.id)),
				...sectionFields(0, { id: unnamed.id }, [
					{ id: main!.items[0]!.id, kind: 'note', text: 'Sandwiches' },
				]),
			}),
		)

		const sections = await menuSections(menu.id)
		expect(sections.map((section) => section.id)).toEqual([unnamed.id])
		expect(
			await prisma.menuItem.count({ where: { id: drinks!.items[0]!.id } }),
		).toBe(0)
	})

	test('a card the editor changed, removed meanwhile by another member, is saved again', async () => {
		const { session, menu, recipes, unnamed, cards } = await menuWithCards([
			'Roast chicken',
			'Potatoes',
		])
		const loaded = await loadedIds(menu.id)
		await prisma.menuItem.delete({ where: { id: cards[1]!.id } })

		redirectLocation(
			await saveMenu(session, menu.id, {
				title: 'Sunday lunch',
				...loaded,
				...sectionFields(0, { id: unnamed.id }, [
					{
						id: cards[0]!.id,
						recipeId: recipes[0]!.id,
						scaleMultiplier: '1',
					},
					{
						id: cards[1]!.id,
						recipeId: recipes[1]!.id,
						scaleMultiplier: '3',
					},
				]),
			}),
		)

		const after = await menuItems(menu.id)
		expect(after).toHaveLength(2)
		expect(after[0]!.id).toBe(cards[0]!.id)
		expect(after[1]).toMatchObject({
			recipeId: recipes[1]!.id,
			recipeTitle: 'Potatoes',
			scaleMultiplier: 3,
			order: 1,
		})
		expect(after[1]!.id).not.toBe(cards[1]!.id)
	})
})

describe('menu note cards', () => {
	function menuShoppingLines(menuId: string) {
		return prisma.menuShoppingLine.findMany({
			where: { item: { section: { menuId } } },
			orderBy: [{ item: { order: 'asc' } }, { order: 'asc' }],
		})
	}

	test('recipe and note cards order freely within a section', async () => {
		const session = await setupUser()
		const menu = await createMenuWithId(session, 'Terrace Dinner')
		const hummus = await createRecipe(session, session.householdId, 'Hummus')

		// The canonical shape: a drink note (with one Shopping line) between
		// recipe cards' positions — note first, recipe second…
		redirectLocation(
			await saveMenu(session, menu.id, {
				title: 'Terrace Dinner',
				...(await unnamedItemsFields(menu.id, [
					{
						kind: 'note',
						text: 'Drinks: cold lemonade',
						'shoppingLines[0].name': 'lemons',
					},
					{ kind: 'recipe', recipeId: hummus.id, scaleMultiplier: '1' },
				])),
			}),
		)
		let items = await menuItems(menu.id)
		expect(items.map((i) => i.kind)).toEqual(['note', 'recipe'])

		// …then reordered the other way round in one save.
		redirectLocation(
			await saveMenu(session, menu.id, {
				title: 'Terrace Dinner',
				...(await unnamedItemsFields(menu.id, [
					{
						id: items[1]!.id,
						kind: 'recipe',
						recipeId: hummus.id,
						scaleMultiplier: '1',
					},
					{
						id: items[0]!.id,
						kind: 'note',
						text: 'Drinks: cold lemonade',
						'shoppingLines[0].name': 'lemons',
					},
				])),
			}),
		)
		items = await menuItems(menu.id)
		expect(items.map((i) => i.kind)).toEqual(['recipe', 'note'])
		expect(items.map((i) => i.order)).toEqual([0, 1])
		// The note kept its shopping line through the reorder
		const lines = await menuShoppingLines(menu.id)
		expect(lines.map((l) => l.name)).toEqual(['lemons'])
	})

	test('note text and line names are required', async () => {
		const session = await setupUser()
		const menu = await createMenuWithId(session, 'Terrace Dinner')

		const noText = (await saveMenu(session, menu.id, {
			title: 'Terrace Dinner',
			...(await unnamedItemsFields(menu.id, [{ kind: 'note' }])),
		})) as any
		expect(noText.init?.status).toBe(400)
		expect(noText.data.result.error['sections[0].items[0].text']).toEqual([
			'Write the note, or remove it',
		])

		const noLineName = (await saveMenu(session, menu.id, {
			title: 'Terrace Dinner',
			...(await unnamedItemsFields(menu.id, [
				{ kind: 'note', text: 'Drinks', 'shoppingLines[0].quantity': '2' },
			])),
		})) as any
		expect(noLineName.init?.status).toBe(400)
		expect(
			noLineName.data.result.error[
				'sections[0].items[0].shoppingLines[0].name'
			],
		).toEqual(['Name this line, or remove it'])

		expect(await menuItems(menu.id)).toHaveLength(0)
	})

	test('editing a note updates its text and rewrites lines in submitted order', async () => {
		const session = await setupUser()
		const menu = await createMenuWithId(session, 'Terrace Dinner')
		redirectLocation(
			await saveMenu(session, menu.id, {
				title: 'Terrace Dinner',
				...(await unnamedItemsFields(menu.id, [
					{
						kind: 'note',
						text: 'Drinks',
						'shoppingLines[0].name': 'lemons',
						'shoppingLines[1].name': 'mint',
					},
				])),
			}),
		)
		const [note] = await menuItems(menu.id)

		redirectLocation(
			await saveMenu(session, menu.id, {
				title: 'Terrace Dinner',
				...(await unnamedItemsFields(menu.id, [
					{
						id: note!.id,
						kind: 'note',
						text: 'Drinks and dessert supplies',
						'shoppingLines[0].name': 'mint',
						'shoppingLines[0].quantity': '2',
						'shoppingLines[0].unit': 'bunches',
						'shoppingLines[1].name': 'sparkling water',
					},
				])),
			}),
		)

		const [updated] = await menuItems(menu.id)
		expect(updated!.id).toBe(note!.id)
		expect(updated!.note).toBe('Drinks and dessert supplies')
		const lines = await menuShoppingLines(menu.id)
		expect(lines.map((l) => [l.name, l.quantity, l.unit, l.order])).toEqual([
			['mint', '2', 'bunches', 0],
			['sparkling water', null, null, 1],
		])
	})

	test('removing a note card removes its shopping lines with it', async () => {
		const session = await setupUser()
		const menu = await createMenuWithId(session, 'Terrace Dinner')
		redirectLocation(
			await saveMenu(session, menu.id, {
				title: 'Terrace Dinner',
				...(await unnamedItemsFields(menu.id, [
					{ kind: 'note', text: 'Drinks', 'shoppingLines[0].name': 'lemons' },
				])),
			}),
		)
		expect(await menuShoppingLines(menu.id)).toHaveLength(1)

		// A save without the note removes the card and its lines.
		redirectLocation(
			await saveMenu(session, menu.id, {
				title: 'Terrace Dinner',
				...(await unnamedItemsFields(menu.id, [])),
			}),
		)
		expect(await menuItems(menu.id)).toHaveLength(0)
		expect(await prisma.menuShoppingLine.findMany()).toHaveLength(0)
	})

	test('a stored card never changes kind', async () => {
		const session = await setupUser()
		const menu = await createMenuWithId(session, 'Terrace Dinner')
		const hummus = await createRecipe(session, session.householdId, 'Hummus')
		redirectLocation(
			await saveMenu(session, menu.id, {
				title: 'Terrace Dinner',
				...(await unnamedItemsFields(menu.id, [
					{ kind: 'recipe', recipeId: hummus.id, scaleMultiplier: '1' },
				])),
			}),
		)
		const [item] = await menuItems(menu.id)

		await expect(
			saveMenu(session, menu.id, {
				title: 'Terrace Dinner',
				...(await unnamedItemsFields(menu.id, [
					{ id: item!.id, kind: 'note', text: 'now a note' },
				])),
			}),
		).rejects.toEqual(expect.objectContaining({ status: 400 }))
		const [unchanged] = await menuItems(menu.id)
		expect(unchanged).toMatchObject({ kind: 'recipe', recipeId: hummus.id })
	})

	test('a note card moves to another section with its lines', async () => {
		const session = await setupUser()
		const menu = await createMenuWithId(session, 'Terrace Dinner')
		const unnamed = await unnamedSection(menu.id)
		redirectLocation(
			await saveMenu(session, menu.id, {
				title: 'Terrace Dinner',
				...sectionFields(0, { id: unnamed.id }, [
					{ kind: 'note', text: 'Drinks', 'shoppingLines[0].name': 'lemons' },
				]),
				...sectionFields(1, { name: 'Dessert' }, []),
			}),
		)
		const before = await menuSections(menu.id)
		const [note] = before[0]!.items
		const dessert = before[1]!

		redirectLocation(
			await saveMenu(session, menu.id, {
				title: 'Terrace Dinner',
				...sectionFields(0, { id: unnamed.id }, []),
				...sectionFields(1, { id: dessert.id, name: 'Dessert' }, [
					{ id: note!.id, kind: 'note', text: 'Drinks' },
				]),
			}),
		)

		const after = await menuSections(menu.id)
		expect(after[0]!.items).toHaveLength(0)
		expect(after[1]!.items.map((i) => i.id)).toEqual([note!.id])
		// This save's note posted no lines, so its lines were rewritten to
		// none. A note keeps its lines only by posting them.
		expect(await menuShoppingLines(menu.id)).toHaveLength(0)
	})

	test('the detail loader returns note cards with ordered lines', async () => {
		const session = await setupUser()
		const menu = await createMenuWithId(session, 'Terrace Dinner')
		const hummus = await createRecipe(session, session.householdId, 'Hummus')
		redirectLocation(
			await saveMenu(session, menu.id, {
				title: 'Terrace Dinner',
				...(await unnamedItemsFields(menu.id, [
					{ kind: 'recipe', recipeId: hummus.id, scaleMultiplier: '1' },
					{
						kind: 'note',
						text: 'Drinks',
						'shoppingLines[0].name': 'lemons',
						'shoppingLines[0].quantity': '6',
						'shoppingLines[1].name': 'mint',
					},
				])),
			}),
		)

		const request = await makeRequest(session, `/recipes/menus/${menu.id}`)
		const result = (await detailLoader({
			request,
			...makeMenuArgs(menu.id),
		})) as {
			menu: {
				sections: Array<{
					items: Array<{
						kind: string
						note: string | null
						shoppingLines: Array<{
							name: string
							quantity: string | null
							unit: string | null
						}>
					}>
				}>
			}
		}
		const items = result.menu.sections[0]!.items
		expect(items.map((i) => i.kind)).toEqual(['recipe', 'note'])
		expect(items[1]!.note).toBe('Drinks')
		expect(items[1]!.shoppingLines).toEqual([
			expect.objectContaining({ name: 'lemons', quantity: '6', unit: null }),
			expect.objectContaining({ name: 'mint', quantity: null, unit: null }),
		])
	})
})
