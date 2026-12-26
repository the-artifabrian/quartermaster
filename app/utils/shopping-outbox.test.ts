import { describe, expect, test } from 'vitest'
import { type DisplayShoppingItem } from './shopping-optimistic.ts'
import {
	clearAllOutbox,
	clearOutboxScope,
	computeRetryBackoffMs,
	createMemoryOutboxStorage,
	enqueueAddInOutbox,
	enqueueCheckInOutbox,
	listOutboxEntries,
	reconcileCheckAgainstServer,
	removeOutboxEntry,
	type ShoppingOutboxScope,
} from './shopping-outbox.ts'

const SCOPE_A: ShoppingOutboxScope = { userId: 'u1', householdId: 'h1' }
const SCOPE_B_USER: ShoppingOutboxScope = { userId: 'u2', householdId: 'h1' }
const SCOPE_B_HOUSE: ShoppingOutboxScope = { userId: 'u1', householdId: 'h2' }

function makeItem(
	overrides: Partial<DisplayShoppingItem> = {},
): DisplayShoppingItem {
	return {
		id: 'item-1',
		listId: 'list-1',
		name: 'Rice',
		quantity: '200',
		unit: 'g',
		checked: false,
		checkVersion: 3,
		lastCheckMutationId: null,
		source: 'manual',
		horizon: 'next',
		createdAt: new Date('2026-12-01T10:00:00.000Z'),
		display: { quantity: '200', unit: 'g', combined: false },
		...overrides,
	}
}

describe('shopping-outbox', () => {
	test('check and quick-add entries persist and round-trip Date on itemSnapshot', async () => {
		const storage = createMemoryOutboxStorage()
		const item = makeItem()

		const check = await enqueueCheckInOutbox(storage, SCOPE_A, {
			item,
			desiredChecked: true,
			now: 1_000,
			makeId: () => 'mut-1',
		})
		const add = await enqueueAddInOutbox(storage, SCOPE_A, {
			listId: 'list-1',
			name: 'Lemons',
			quantity: '2',
			unit: null,
			horizon: 'next',
			now: 2_000,
			makeId: () => 'add-1',
		})

		expect(check).not.toBeNull()
		const entries = await listOutboxEntries(storage, SCOPE_A)
		expect(entries).toHaveLength(2)

		const storedCheck = entries.find((e) => e.kind === 'check')
		expect(storedCheck).toMatchObject({
			kind: 'check',
			itemId: 'item-1',
			listId: 'list-1',
			observedVersion: 3,
			desiredChecked: true,
			mutationId: 'mut-1',
			sent: false,
		})
		expect(storedCheck?.itemSnapshot.createdAt).toBeInstanceOf(Date)
		expect(storedCheck?.itemSnapshot.createdAt.toISOString()).toBe(
			'2026-12-01T10:00:00.000Z',
		)

		const storedAdd = entries.find((e) => e.kind === 'add')
		expect(storedAdd).toMatchObject({
			kind: 'add',
			key: add.key,
			name: 'Lemons',
			quantity: '2',
			unit: null,
			horizon: 'next',
		})
	})

	test('entries are strictly scoped by userId and householdId; clearOutboxScope leaves other scopes intact', async () => {
		const storage = createMemoryOutboxStorage()
		await enqueueAddInOutbox(storage, SCOPE_A, {
			listId: 'list-1',
			name: 'Milk',
			horizon: 'next',
			now: 1_000,
			makeId: () => 'a1',
		})
		await enqueueAddInOutbox(storage, SCOPE_B_USER, {
			listId: 'list-1',
			name: 'Oats',
			horizon: 'next',
			now: 1_000,
			makeId: () => 'b1',
		})
		await enqueueAddInOutbox(storage, SCOPE_B_HOUSE, {
			listId: 'list-2',
			name: 'Eggs',
			horizon: 'next',
			now: 1_000,
			makeId: () => 'c1',
		})

		expect(
			(await listOutboxEntries(storage, SCOPE_A)).map((e) => e.key),
		).toEqual([`u1:h1:add:next:milk`])
		expect(
			(await listOutboxEntries(storage, SCOPE_B_USER)).map((e) => e.key),
		).toEqual([`u2:h1:add:next:oats`])
		expect(
			(await listOutboxEntries(storage, SCOPE_B_HOUSE)).map((e) => e.key),
		).toEqual([`u1:h2:add:next:eggs`])

		await clearOutboxScope(storage, SCOPE_A)
		expect(await listOutboxEntries(storage, SCOPE_A)).toEqual([])
		expect(await listOutboxEntries(storage, SCOPE_B_USER)).toHaveLength(1)
		expect(await listOutboxEntries(storage, SCOPE_B_HOUSE)).toHaveLength(1)
	})

	test('clearAllOutbox wipes entries across every user and household (logout cleanup)', async () => {
		const storage = createMemoryOutboxStorage()
		await enqueueCheckInOutbox(storage, SCOPE_A, {
			item: makeItem(),
			desiredChecked: true,
			now: 1_000,
			makeId: () => 'm1',
		})
		await enqueueAddInOutbox(storage, SCOPE_B_USER, {
			listId: 'list-1',
			name: 'Bread',
			horizon: 'next',
			now: 1_000,
			makeId: () => 'm2',
		})
		await enqueueAddInOutbox(storage, SCOPE_B_HOUSE, {
			listId: 'list-2',
			name: 'Apples',
			horizon: 'later',
			now: 1_000,
			makeId: () => 'm3',
		})

		await clearAllOutbox(storage)
		expect(await listOutboxEntries(storage, SCOPE_A)).toEqual([])
		expect(await listOutboxEntries(storage, SCOPE_B_USER)).toEqual([])
		expect(await listOutboxEntries(storage, SCOPE_B_HOUSE)).toEqual([])
	})

	test('toggling the same unsent item back to its original checked state removes the entry', async () => {
		const storage = createMemoryOutboxStorage()
		const item = makeItem({ checked: false })

		const first = await enqueueCheckInOutbox(storage, SCOPE_A, {
			item,
			desiredChecked: true,
			now: 1_000,
			makeId: () => 'mut-1',
		})
		expect(first).not.toBeNull()
		expect(await listOutboxEntries(storage, SCOPE_A)).toHaveLength(1)

		const second = await enqueueCheckInOutbox(storage, SCOPE_A, {
			item,
			desiredChecked: false,
			now: 1_100,
			makeId: () => 'mut-2',
		})
		expect(second).toBeNull()
		expect(await listOutboxEntries(storage, SCOPE_A)).toEqual([])
	})

	test('toggling the same item after it was sent keeps the entry with original sent fields so reconciliation runs', async () => {
		const storage = createMemoryOutboxStorage()
		const item = makeItem({ checked: false, checkVersion: 5 })
		const initial = await enqueueCheckInOutbox(storage, SCOPE_A, {
			item,
			desiredChecked: true,
			now: 1_000,
			makeId: () => 'mut-1',
		})
		expect(initial).not.toBeNull()

		const sentEntry = {
			...initial!,
			sent: true,
			sentChecked: true,
		}
		await storage.put(sentEntry)

		const reversed = await enqueueCheckInOutbox(storage, SCOPE_A, {
			item,
			desiredChecked: false,
			now: 1_500,
			makeId: () => 'mut-2',
		})
		expect(reversed).toMatchObject({
			kind: 'check',
			sent: true,
			sentChecked: true,
			observedVersion: 5,
			mutationId: 'mut-1',
			desiredChecked: false,
		})
	})

	test('duplicate quick-adds with same normalized name and horizon deduplicate and update quantity/unit when provided', async () => {
		const storage = createMemoryOutboxStorage()
		const first = await enqueueAddInOutbox(storage, SCOPE_A, {
			listId: 'list-1',
			name: '  Lemons ',
			quantity: '2',
			unit: null,
			horizon: 'next',
			now: 1_000,
			makeId: () => 'add-1',
		})
		const second = await enqueueAddInOutbox(storage, SCOPE_A, {
			listId: 'list-1',
			name: 'lemons',
			quantity: '4',
			unit: 'pcs',
			horizon: 'next',
			now: 2_000,
			makeId: () => 'add-2',
		})
		expect(second.key).toBe(first.key)
		expect(second.quantity).toBe('4')
		expect(second.unit).toBe('pcs')

		// Keeping existing qty/unit when duplicate provides none.
		const third = await enqueueAddInOutbox(storage, SCOPE_A, {
			listId: 'list-1',
			name: 'LEMONS',
			quantity: null,
			unit: null,
			horizon: 'next',
			now: 3_000,
			makeId: () => 'add-3',
		})
		expect(third.quantity).toBe('4')
		expect(third.unit).toBe('pcs')

		// Different horizon keeps a separate entry.
		await enqueueAddInOutbox(storage, SCOPE_A, {
			listId: 'list-1',
			name: 'lemons',
			horizon: 'later',
			now: 4_000,
			makeId: () => 'add-4',
		})
		expect(await listOutboxEntries(storage, SCOPE_A)).toHaveLength(2)

		await removeOutboxEntry(storage, first.key)
		expect(await listOutboxEntries(storage, SCOPE_A)).toHaveLength(1)
	})

	test('computeRetryBackoffMs uses exponential backoff capped at 60s', () => {
		expect(computeRetryBackoffMs(0)).toBe(0)
		expect(computeRetryBackoffMs(-2)).toBe(0)
		expect(computeRetryBackoffMs(1)).toBe(2_000)
		expect(computeRetryBackoffMs(2)).toBe(4_000)
		expect(computeRetryBackoffMs(3)).toBe(8_000)
		expect(computeRetryBackoffMs(4)).toBe(16_000)
		expect(computeRetryBackoffMs(5)).toBe(32_000)
		expect(computeRetryBackoffMs(6)).toBe(60_000)
		expect(computeRetryBackoffMs(20)).toBe(60_000)
	})

	test('reconcileCheckAgainstServer handles missing, unchanged, ownCommit, reversed ownCommit, and concurrent conflicts', async () => {
		const storage = createMemoryOutboxStorage()
		const baseItem = makeItem({ checked: false, checkVersion: 3 })
		const entry = (await enqueueCheckInOutbox(storage, SCOPE_A, {
			item: baseItem,
			desiredChecked: true,
			now: 1_000,
			makeId: () => 'mut-1',
		}))!

		// Missing item.
		expect(reconcileCheckAgainstServer(entry, null)).toEqual({
			action: 'drop',
			notice: 'Rice: This item was removed.',
		})

		// Unchanged version, unsent, server already matches desired.
		expect(
			reconcileCheckAgainstServer(
				entry,
				makeItem({ checked: true, checkVersion: 3 }),
			),
		).toEqual({
			action: 'satisfied',
			item: makeItem({ checked: true, checkVersion: 3 }),
		})

		// Unchanged version, still needs write.
		expect(
			reconcileCheckAgainstServer(
				entry,
				makeItem({ checked: false, checkVersion: 3 }),
			),
		).toEqual({ action: 'keep' })

		// Unchanged version when sent: keep (uncertain request may still commit).
		const sent = { ...entry, sent: true, sentChecked: true }
		expect(
			reconcileCheckAgainstServer(
				sent,
				makeItem({ checked: true, checkVersion: 3 }),
			),
		).toEqual({ action: 'keep' })

		// Own commit matching desired.
		const committed = makeItem({
			checked: true,
			checkVersion: 4,
			lastCheckMutationId: 'mut-1',
		})
		expect(reconcileCheckAgainstServer(sent, committed)).toEqual({
			action: 'satisfied',
			item: committed,
		})

		// Own commit when user reversed desired after send -> advance to new version.
		const reversed = { ...sent, desiredChecked: false }
		expect(
			reconcileCheckAgainstServer(reversed, committed, () => 'mut-2'),
		).toEqual({
			action: 'advance',
			item: committed,
			entry: {
				...reversed,
				itemSnapshot: committed,
				observedVersion: 4,
				mutationId: 'mut-2',
				sent: false,
				sentChecked: undefined,
				attempts: 0,
				nextRetryAt: 0,
			},
		})

		// Concurrent edit by another Household member -> conflict notice.
		const edited = makeItem({
			checked: false,
			quantity: '600',
			checkVersion: 4,
			lastCheckMutationId: 'someone-else',
			display: { quantity: '600', unit: 'g', combined: false },
		})
		expect(reconcileCheckAgainstServer(sent, edited)).toEqual({
			action: 'conflict',
			item: edited,
			notice:
				'Rice: This item changed. Check its current amount before checking again.',
		})
	})
})
