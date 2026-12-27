import { RouterContextProvider } from 'react-router'
import { describe, expect, test, vi } from 'vitest'

vi.mock('#app/utils/household-events.server.ts', () => ({
	emitHouseholdEvent: vi.fn(),
}))

import { prisma } from '#app/utils/db.server.ts'
import { createSignedInHousehold } from '#tests/db-utils.ts'
import { BASE_URL, getSessionCookieHeader } from '#tests/utils.ts'
import { action } from './shopping-add.tsx'
import '#tests/setup/db-setup.ts'

async function postAdd(
	session: { id: string },
	fields: Record<string, string>,
) {
	const request = new Request(`${BASE_URL}/resources/shopping-add`, {
		method: 'POST',
		headers: {
			cookie: await getSessionCookieHeader(session),
			'Content-Type': 'application/x-www-form-urlencoded',
		},
		body: new URLSearchParams(fields),
	})
	return action({
		request,
		params: {},
		context: new RouterContextProvider(),
		url: new URL(request.url),
		pattern: '/resources/shopping-add',
	})
}

describe('/resources/shopping-add literalName', () => {
	test('preserves names starting with numbers verbatim when literalName=true', async () => {
		const session = await createSignedInHousehold()

		const response = await postAdd(session, {
			name: '5 spice powder',
			horizon: 'next',
			literalName: 'true',
		})
		expect(response.status).toBe(200)
		const payload = (await response.json()) as {
			status: string
			item: { name: string; quantity: string | null; unit: string | null }
		}
		expect(payload.status).toBe('success')
		expect(payload.item).toMatchObject({
			name: '5 spice powder',
			quantity: null,
			unit: null,
		})

		const saved = await prisma.shoppingListItem.findMany({
			where: { list: { householdId: session.householdId } },
			select: { name: true, quantity: true, unit: true, horizon: true },
		})
		expect(saved).toEqual([
			{
				name: '5 spice powder',
				quantity: null,
				unit: null,
				horizon: 'next',
			},
		])
	})

	test('promotes an unchecked Later match and deduplicates an existing Next shop match', async () => {
		const session = await createSignedInHousehold()
		const list = await prisma.shoppingList.create({
			data: {
				userId: session.userId,
				householdId: session.householdId,
				items: {
					create: {
						name: '3 cheese blend',
						horizon: 'later',
						checked: false,
					},
				},
			},
		})

		const moved = await postAdd(session, {
			name: '3 cheese blend',
			horizon: 'next',
			literalName: 'true',
		})
		expect((await moved.json()) as { status: string }).toEqual({
			status: 'moved',
		})

		const deduped = await postAdd(session, {
			name: '3 cheese blend',
			horizon: 'next',
			literalName: 'true',
		})
		expect((await deduped.json()) as { status: string }).toEqual({
			status: 'already_on_list',
		})

		const rows = await prisma.shoppingListItem.findMany({
			where: { listId: list.id },
			select: { name: true, horizon: true },
		})
		expect(rows).toEqual([{ name: '3 cheese blend', horizon: 'next' }])
	})
})
