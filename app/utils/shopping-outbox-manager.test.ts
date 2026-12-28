import { describe, expect, test, vi } from 'vitest'
import { type DisplayShoppingItem } from './shopping-optimistic.ts'
import {
	createMemoryOutboxStorage,
	listOutboxEntries,
} from './shopping-outbox.ts'
import { createShoppingOutboxManager } from './shopping-outbox-manager.ts'

const SCOPE = { userId: 'u1', householdId: 'h1' }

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
		checkVersion: 1,
		lastCheckMutationId: null,
		source: 'manual',
		horizon: 'next',
		createdAt: new Date('2026-12-01T10:00:00.000Z'),
		display: { quantity: '200', unit: 'g', combined: false },
		...overrides,
	}
}

function makeJsonResponse(body: unknown, status = 200) {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'Content-Type': 'application/json' },
	})
}

describe('shopping-outbox-manager', () => {
	test('offline toggle and quick-add persist in storage without firing fetch calls', async () => {
		const storage = createMemoryOutboxStorage()
		const fetchImpl = vi.fn<typeof fetch>()
		const clearLoaderCache = vi.fn()
		const manager = createShoppingOutboxManager({
			storage,
			fetchImpl,
			clearLoaderCache,
			isOnline: () => false,
			isHidden: () => false,
		})

		await manager.setScope(SCOPE)
		manager.setActiveListId('list-1')
		manager.toggleCheck(makeItem())
		const queuedAdd = await manager.enqueueAdd({
			listId: 'list-1',
			name: 'Milk',
			horizon: 'next',
		})

		await vi.waitFor(async () => {
			expect(await listOutboxEntries(storage, SCOPE)).toHaveLength(2)
		})
		expect(fetchImpl).not.toHaveBeenCalled()
		expect(clearLoaderCache).toHaveBeenCalled()
		expect(manager.getCheckState('item-1')).toBe('queued')
		expect(manager.getQueuedAdds('list-1').map((a) => a.key)).toEqual([
			queuedAdd.key,
		])
	})

	test('online flush auto-commits queued check and quick-add, notifies add flushed only for adds, and never triggers extra checks refresh', async () => {
		const storage = createMemoryOutboxStorage()
		let online = false
		const onAddFlushed = vi.fn()
		const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
			const url = String(input)
			if (url.startsWith('/resources/shopping-check')) {
				const params = init?.body as URLSearchParams
				return makeJsonResponse({
					status: 'success',
					item: makeItem({
						checked: params.get('checked') === 'true',
						checkVersion: 2,
						lastCheckMutationId: params.get('mutationId'),
					}),
				})
			}
			if (url === '/resources/shopping-add') {
				return makeJsonResponse({
					status: 'success',
					item: { id: 'new-1', name: 'Milk', checkVersion: 0 },
				})
			}
			throw new Error(`Unexpected url: ${url}`)
		})

		const manager = createShoppingOutboxManager({
			storage,
			fetchImpl,
			clearLoaderCache: vi.fn(),
			isOnline: () => online,
			isHidden: () => false,
		})
		manager.onAddFlushed(onAddFlushed)

		await manager.setScope(SCOPE)
		manager.setActiveListId('list-1')
		manager.toggleCheck(makeItem())
		await manager.enqueueAdd({
			listId: 'list-1',
			name: 'Milk',
			horizon: 'next',
		})
		await vi.waitFor(async () => {
			expect(await listOutboxEntries(storage, SCOPE)).toHaveLength(2)
		})

		online = true
		await manager.flush({ reason: 'online' })

		expect(await listOutboxEntries(storage, SCOPE)).toEqual([])
		expect(onAddFlushed).toHaveBeenCalledTimes(1)
		expect(manager.getCheckState('item-1')).toBeUndefined()
		expect(manager.getQueuedAdds('list-1')).toEqual([])
	})

	test('online check-only success does not fire onAddFlushed', async () => {
		const storage = createMemoryOutboxStorage()
		const onAddFlushed = vi.fn()
		const fetchImpl = vi.fn<typeof fetch>(async (_input, init) => {
			const params = init?.body as URLSearchParams
			return makeJsonResponse({
				status: 'success',
				item: makeItem({
					checked: true,
					checkVersion: 2,
					lastCheckMutationId: params.get('mutationId'),
				}),
			})
		})
		const manager = createShoppingOutboxManager({
			storage,
			fetchImpl,
			clearLoaderCache: vi.fn(),
			isOnline: () => true,
			isHidden: () => false,
		})
		manager.onAddFlushed(onAddFlushed)
		await manager.setScope(SCOPE)
		manager.setActiveListId('list-1')
		manager.toggleCheck(makeItem())
		await vi.waitFor(() => {
			expect(manager.getCheckState('item-1')).toBeUndefined()
		})
		expect(onAddFlushed).not.toHaveBeenCalled()
	})

	test('failed online check applies exponential backoff for visibility flush while online and manual retry bypass backoff', async () => {
		const storage = createMemoryOutboxStorage()
		let nowMs = 10_000
		let calls = 0
		const fetchImpl = vi.fn<typeof fetch>(async () => {
			calls++
			throw new TypeError('Failed to fetch')
		})
		const manager = createShoppingOutboxManager({
			storage,
			fetchImpl,
			clearLoaderCache: vi.fn(),
			isOnline: () => true,
			isHidden: () => false,
			now: () => nowMs,
		})
		await manager.setScope(SCOPE)
		manager.setActiveListId('list-1')
		manager.toggleCheck(makeItem())

		await vi.waitFor(() => {
			expect(manager.getCheckState('item-1')).toBe('failed')
		})
		const callsAfterInitial = calls
		expect(callsAfterInitial).toBeGreaterThanOrEqual(2)

		// Before backoff expires, visibility flush must not retry.
		nowMs += 500
		await manager.flush({ reason: 'visibility' })
		expect(calls).toBe(callsAfterInitial)

		// After backoff expires, visibility flush retries.
		nowMs += 5_000
		await manager.flush({ reason: 'visibility' })
		expect(calls).toBeGreaterThan(callsAfterInitial)

		// Online event bypasses backoff immediately.
		const callsBeforeOnline = calls
		await manager.flush({ reason: 'online' })
		expect(calls).toBeGreaterThan(callsBeforeOnline)
	})

	test('going offline mid-write keeps entry queued (preserving sent flag) so next online flush reconciles with GET first', async () => {
		const storage = createMemoryOutboxStorage()
		let online = true
		const methods: string[] = []
		const fetchImpl = vi.fn<typeof fetch>(async (_input, init) => {
			const method = init?.method ?? 'GET'
			methods.push(method)
			if (methods.length === 1) {
				online = false
				throw new TypeError('Failed to fetch')
			}
			if (method === 'GET') {
				return makeJsonResponse({
					status: 'success',
					item: makeItem({
						checked: true,
						checkVersion: 2,
						lastCheckMutationId: 'mut-unknown',
						quantity: '600',
						display: { quantity: '600', unit: 'g', combined: false },
					}),
				})
			}
			throw new Error('Should not POST after conflict')
		})
		const manager = createShoppingOutboxManager({
			storage,
			fetchImpl,
			clearLoaderCache: vi.fn(),
			isOnline: () => online,
			isHidden: () => false,
		})
		await manager.setScope(SCOPE)
		manager.setActiveListId('list-1')
		manager.toggleCheck(makeItem())

		await vi.waitFor(() => {
			expect(manager.getCheckState('item-1')).toBe('queued')
		})
		const stored = await listOutboxEntries(storage, SCOPE)
		expect(stored[0]).toMatchObject({ kind: 'check', sent: true })

		online = true
		await manager.flush({ reason: 'online' })
		expect(methods).toEqual(['POST', 'GET'])
		expect(manager.getCheckState('item-1')).toBeUndefined()
		expect(manager.getNotices('list-1')).toEqual([
			'Rice: This item changed. Check its current amount before checking again.',
		])
	})

	test('clearOnLogout wipes all scopes and aborts pending work', async () => {
		const storage = createMemoryOutboxStorage()
		const manager = createShoppingOutboxManager({
			storage,
			fetchImpl: vi.fn<typeof fetch>(),
			clearLoaderCache: vi.fn(),
			isOnline: () => false,
			isHidden: () => false,
		})
		await manager.setScope(SCOPE)
		manager.setActiveListId('list-1')
		manager.toggleCheck(makeItem())
		await manager.enqueueAdd({
			listId: 'list-1',
			name: 'Apples',
			horizon: 'next',
		})
		await vi.waitFor(async () => {
			expect(await listOutboxEntries(storage, SCOPE)).toHaveLength(2)
		})

		await manager.clearOnLogout()
		expect(await listOutboxEntries(storage, SCOPE)).toEqual([])
		expect(manager.getPendingCheckIds('list-1')).toEqual([])
		expect(manager.getQueuedAdds('list-1')).toEqual([])
	})

	test('takeBackQueuedAdd removes an unsent quick-add cleanly', async () => {
		const storage = createMemoryOutboxStorage()
		const manager = createShoppingOutboxManager({
			storage,
			fetchImpl: vi.fn<typeof fetch>(),
			clearLoaderCache: vi.fn(),
			isOnline: () => false,
			isHidden: () => false,
		})
		await manager.setScope(SCOPE)
		const add = await manager.enqueueAdd({
			listId: 'list-1',
			name: 'Lemons',
			horizon: 'next',
		})
		expect(await manager.takeBackQueuedAdd(add.key)).toBe(true)
		expect(await manager.takeBackQueuedAdd(add.key)).toBe(false)
		expect(await listOutboxEntries(storage, SCOPE)).toEqual([])
	})

	test('clearOnLogout racing with enqueueAdd never resurrects entries or leaks into next user', async () => {
		const storage = createMemoryOutboxStorage()
		const fetchImpl = vi.fn<typeof fetch>()
		const manager = createShoppingOutboxManager({
			storage,
			fetchImpl,
			clearLoaderCache: vi.fn(),
			isOnline: () => true,
			isHidden: () => false,
		})
		await manager.setScope(SCOPE)
		const addPromise = manager.enqueueAdd({
			listId: 'list-1',
			name: 'Butter',
			horizon: 'next',
			flushImmediately: false,
		})
		const logoutPromise = manager.clearOnLogout()
		await Promise.all([addPromise, logoutPromise])
		expect(await listOutboxEntries(storage, SCOPE)).toEqual([])
		expect(manager.getQueuedAdds('list-1')).toEqual([])
		expect(fetchImpl).not.toHaveBeenCalled()
	})

	test('clearNotices clears only notices for the target list and lets future notices appear', async () => {
		const storage = createMemoryOutboxStorage()
		const fetchImpl = vi.fn<typeof fetch>(async (input) => {
			const url = String(input)
			if (url.includes('item-1')) {
				return makeJsonResponse({ status: 'missing' })
			}
			return makeJsonResponse({ status: 'missing' })
		})
		const manager = createShoppingOutboxManager({
			storage,
			fetchImpl,
			clearLoaderCache: vi.fn(),
			isOnline: () => true,
			isHidden: () => false,
		})
		await manager.setScope(SCOPE)
		manager.setActiveListId('list-1')
		manager.toggleCheck(makeItem({ id: 'item-1', listId: 'list-1' }))
		await vi.waitFor(() => {
			expect(manager.getNotices('list-1')).toHaveLength(1)
		})

		manager.clearNotices('list-2')
		expect(manager.getNotices('list-1')).toHaveLength(1)

		manager.clearNotices('list-1')
		expect(manager.getNotices('list-1')).toEqual([])

		// A fresh notice for another item still appears after dismissal.
		manager.toggleCheck(
			makeItem({ id: 'item-2', listId: 'list-1', name: 'Beans' }),
		)
		await vi.waitFor(() => {
			expect(manager.getNotices('list-1')).toHaveLength(1)
		})
		expect(manager.getNotices('list-1')[0]).toContain('Beans')
	})

	test('toggleCheck ignores queued: IDs without persisting an outbox check entry', async () => {
		const storage = createMemoryOutboxStorage()
		const manager = createShoppingOutboxManager({
			storage,
			fetchImpl: vi.fn<typeof fetch>(),
			clearLoaderCache: vi.fn(),
			isOnline: () => false,
			isHidden: () => false,
		})
		await manager.setScope(SCOPE)
		manager.toggleCheck(makeItem({ id: 'queued:u1:h1:add:next:milk' }))
		expect(manager.getPendingCheckIds('list-1')).toEqual([])
		expect(await listOutboxEntries(storage, SCOPE)).toEqual([])
	})
})
