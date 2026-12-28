import { type ShoppingHorizon } from './shopping-horizon.ts'
import { type DisplayShoppingItem } from './shopping-optimistic.ts'

export const SHOPPING_OUTBOX_DB_NAME = 'qm-shopping-outbox'
export const SHOPPING_OUTBOX_STORE_NAME = 'mutations'
const SHOPPING_OUTBOX_SCOPE_INDEX = 'byScope'
const SHOPPING_OUTBOX_DB_VERSION = 1

const BASE_BACKOFF_MS = 2_000
const MAX_BACKOFF_MS = 60_000

export type ShoppingOutboxScope = {
	userId: string
	householdId: string
}

export type QueuedShoppingCheck = {
	key: string
	scopeKey: string
	userId: string
	householdId: string
	listId: string
	kind: 'check'
	itemId: string
	itemSnapshot: DisplayShoppingItem
	observedVersion: number
	desiredChecked: boolean
	mutationId: string
	sent: boolean
	sentChecked?: boolean
	attempts: number
	nextRetryAt: number
	createdAt: number
	updatedAt: number
}

export type QueuedShoppingAdd = {
	key: string
	scopeKey: string
	userId: string
	householdId: string
	listId: string
	kind: 'add'
	mutationId: string
	name: string
	quantity: string | null
	unit: string | null
	horizon: ShoppingHorizon
	/** Preserve names starting with numbers verbatim (e.g. Staples like "5 spice powder"). */
	literalName?: boolean
	attempts: number
	nextRetryAt: number
	createdAt: number
	updatedAt: number
}

export type ShoppingOutboxEntry = QueuedShoppingCheck | QueuedShoppingAdd

export interface ShoppingOutboxStorage {
	get(key: string): Promise<ShoppingOutboxEntry | undefined>
	listByScope(scopeKey: string): Promise<ShoppingOutboxEntry[]>
	put(entry: ShoppingOutboxEntry): Promise<void>
	delete(key: string): Promise<void>
	deleteByScope(scopeKey: string): Promise<void>
	clearAll(): Promise<void>
}

export function shoppingOutboxScopeKey(scope: ShoppingOutboxScope): string {
	return `${scope.userId}:${scope.householdId}`
}

export function shoppingCheckEntryKey(
	scope: ShoppingOutboxScope,
	itemId: string,
): string {
	return `${shoppingOutboxScopeKey(scope)}:check:${itemId}`
}

function normalizeAddName(name: string): string {
	return name.trim().toLowerCase()
}

export function shoppingAddEntryKey(
	scope: ShoppingOutboxScope,
	horizon: ShoppingHorizon,
	name: string,
): string {
	return `${shoppingOutboxScopeKey(scope)}:add:${horizon}:${normalizeAddName(name)}`
}

function defaultMakeId(): string {
	if (
		typeof crypto !== 'undefined' &&
		typeof crypto.randomUUID === 'function'
	) {
		return crypto.randomUUID()
	}
	return `mut-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

function hydrateEntry(entry: ShoppingOutboxEntry): ShoppingOutboxEntry {
	if (entry.kind === 'check') {
		const rawCreatedAt = entry.itemSnapshot.createdAt
		const createdAt =
			rawCreatedAt instanceof Date
				? new Date(rawCreatedAt.getTime())
				: new Date(rawCreatedAt)
		return {
			...entry,
			itemSnapshot: {
				...entry.itemSnapshot,
				createdAt,
				display: { ...entry.itemSnapshot.display },
			},
		}
	}
	return { ...entry }
}

/**
 * Exponential retry backoff starting at 2s and capped at 60s.
 * Returns 0 when `attempts <= 0`.
 */
export function computeRetryBackoffMs(attempts: number): number {
	if (!Number.isFinite(attempts) || attempts <= 0) return 0
	const exponent = Math.min(20, Math.floor(attempts) - 1)
	return Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** exponent)
}

export function createMemoryOutboxStorage(): ShoppingOutboxStorage {
	const map = new Map<string, ShoppingOutboxEntry>()
	return {
		async get(key) {
			const entry = map.get(key)
			return entry ? hydrateEntry(entry) : undefined
		},
		async listByScope(scopeKey) {
			const entries: ShoppingOutboxEntry[] = []
			for (const entry of map.values()) {
				if (entry.scopeKey === scopeKey) entries.push(hydrateEntry(entry))
			}
			entries.sort((a, b) => a.createdAt - b.createdAt)
			return entries
		},
		async put(entry) {
			map.set(entry.key, hydrateEntry(entry))
		},
		async delete(key) {
			map.delete(key)
		},
		async deleteByScope(scopeKey) {
			for (const [key, entry] of map) {
				if (entry.scopeKey === scopeKey) map.delete(key)
			}
		},
		async clearAll() {
			map.clear()
		},
	}
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
	return new Promise((resolve, reject) => {
		request.onsuccess = () => resolve(request.result)
		request.onerror = () =>
			reject(request.error ?? new Error('IndexedDB request failed'))
	})
}

function transactionDone(tx: IDBTransaction): Promise<void> {
	return new Promise((resolve, reject) => {
		tx.oncomplete = () => resolve()
		tx.onerror = () =>
			reject(tx.error ?? new Error('IndexedDB transaction failed'))
		tx.onabort = () =>
			reject(tx.error ?? new Error('IndexedDB transaction aborted'))
	})
}

/**
 * Durable IndexedDB-backed outbox storage. Falls back cleanly to in-memory
 * storage when IndexedDB is unavailable or blocked (e.g. restricted webviews).
 */
export function createIndexedDbOutboxStorage(): ShoppingOutboxStorage {
	const fallback = createMemoryOutboxStorage()
	let dbPromise: Promise<IDBDatabase | null> | null = null

	function openDb(): Promise<IDBDatabase | null> {
		if (dbPromise) return dbPromise
		if (typeof indexedDB === 'undefined') {
			dbPromise = Promise.resolve(null)
			return dbPromise
		}
		dbPromise = new Promise<IDBDatabase | null>((resolve) => {
			let settledBlocked = false
			try {
				const request = indexedDB.open(
					SHOPPING_OUTBOX_DB_NAME,
					SHOPPING_OUTBOX_DB_VERSION,
				)
				request.onupgradeneeded = () => {
					const db = request.result
					if (!db.objectStoreNames.contains(SHOPPING_OUTBOX_STORE_NAME)) {
						const store = db.createObjectStore(SHOPPING_OUTBOX_STORE_NAME, {
							keyPath: 'key',
						})
						store.createIndex(SHOPPING_OUTBOX_SCOPE_INDEX, 'scopeKey', {
							unique: false,
						})
					}
				}
				request.onsuccess = () => {
					const db = request.result
					if (settledBlocked) {
						db.close()
						return
					}
					db.onversionchange = () => {
						db.close()
						dbPromise = null
					}
					db.onclose = () => {
						dbPromise = null
					}
					resolve(db)
				}
				request.onerror = () => {
					dbPromise = null
					resolve(null)
				}
				request.onblocked = () => {
					settledBlocked = true
					dbPromise = null
					resolve(null)
				}
			} catch {
				dbPromise = null
				resolve(null)
			}
		})
		return dbPromise
	}

	return {
		async get(key) {
			const db = await openDb()
			if (!db) return fallback.get(key)
			try {
				const tx = db.transaction(SHOPPING_OUTBOX_STORE_NAME, 'readonly')
				const raw = (await requestToPromise(
					tx.objectStore(SHOPPING_OUTBOX_STORE_NAME).get(key),
				)) as ShoppingOutboxEntry | undefined
				return raw ? hydrateEntry(raw) : undefined
			} catch {
				dbPromise = null
				return fallback.get(key)
			}
		},
		async listByScope(scopeKey) {
			const db = await openDb()
			if (!db) return fallback.listByScope(scopeKey)
			try {
				const tx = db.transaction(SHOPPING_OUTBOX_STORE_NAME, 'readonly')
				const index = tx
					.objectStore(SHOPPING_OUTBOX_STORE_NAME)
					.index(SHOPPING_OUTBOX_SCOPE_INDEX)
				const raw = (await requestToPromise(
					index.getAll(scopeKey),
				)) as ShoppingOutboxEntry[]
				const entries = raw.map(hydrateEntry)
				entries.sort((a, b) => a.createdAt - b.createdAt)
				return entries
			} catch {
				dbPromise = null
				return fallback.listByScope(scopeKey)
			}
		},
		async put(entry) {
			const clean = hydrateEntry(entry)
			const db = await openDb()
			if (!db) return fallback.put(clean)
			try {
				const tx = db.transaction(SHOPPING_OUTBOX_STORE_NAME, 'readwrite')
				tx.objectStore(SHOPPING_OUTBOX_STORE_NAME).put(clean)
				await transactionDone(tx)
			} catch {
				dbPromise = null
				await fallback.put(clean)
			}
		},
		async delete(key) {
			await fallback.delete(key)
			const db = await openDb()
			if (!db) return
			try {
				const tx = db.transaction(SHOPPING_OUTBOX_STORE_NAME, 'readwrite')
				tx.objectStore(SHOPPING_OUTBOX_STORE_NAME).delete(key)
				await transactionDone(tx)
			} catch {
				dbPromise = null
			}
		},
		async deleteByScope(scopeKey) {
			await fallback.deleteByScope(scopeKey)
			const db = await openDb()
			if (!db) return
			try {
				const tx = db.transaction(SHOPPING_OUTBOX_STORE_NAME, 'readwrite')
				const index = tx
					.objectStore(SHOPPING_OUTBOX_STORE_NAME)
					.index(SHOPPING_OUTBOX_SCOPE_INDEX)
				const keys = await requestToPromise(index.getAllKeys(scopeKey))
				const store = tx.objectStore(SHOPPING_OUTBOX_STORE_NAME)
				for (const key of keys) store.delete(key)
				await transactionDone(tx)
			} catch {
				dbPromise = null
			}
		},
		async clearAll() {
			await fallback.clearAll()
			const db = await openDb()
			if (!db) return
			try {
				const tx = db.transaction(SHOPPING_OUTBOX_STORE_NAME, 'readwrite')
				tx.objectStore(SHOPPING_OUTBOX_STORE_NAME).clear()
				await transactionDone(tx)
			} catch {
				dbPromise = null
				// Best-effort clear; ignore blocked storage errors on logout.
			}
		},
	}
}

export function listOutboxEntries(
	storage: ShoppingOutboxStorage,
	scope: ShoppingOutboxScope,
): Promise<ShoppingOutboxEntry[]> {
	return storage.listByScope(shoppingOutboxScopeKey(scope))
}

export function putOutboxEntry(
	storage: ShoppingOutboxStorage,
	entry: ShoppingOutboxEntry,
): Promise<void> {
	return storage.put(entry)
}

export function removeOutboxEntry(
	storage: ShoppingOutboxStorage,
	key: string,
): Promise<void> {
	return storage.delete(key)
}

export function clearOutboxScope(
	storage: ShoppingOutboxStorage,
	scope: ShoppingOutboxScope,
): Promise<void> {
	return storage.deleteByScope(shoppingOutboxScopeKey(scope))
}

export function clearAllOutbox(storage: ShoppingOutboxStorage): Promise<void> {
	return storage.clearAll()
}

/**
 * Queues or updates a Shopping check intent. Returns `null` when toggling an
 * unsent entry back to its original confirmed checked state cancels it out.
 */
export async function enqueueCheckInOutbox(
	storage: ShoppingOutboxStorage,
	scope: ShoppingOutboxScope,
	{
		item,
		desiredChecked,
		now = Date.now(),
		makeId = defaultMakeId,
	}: {
		item: DisplayShoppingItem
		desiredChecked: boolean
		now?: number
		makeId?: () => string
	},
): Promise<QueuedShoppingCheck | null> {
	const scopeKey = shoppingOutboxScopeKey(scope)
	const key = shoppingCheckEntryKey(scope, item.id)
	const existing = await storage.get(key)

	if (existing && existing.kind === 'check') {
		if (!existing.sent && existing.itemSnapshot.checked === desiredChecked) {
			await storage.delete(key)
			return null
		}
		const updated: QueuedShoppingCheck = {
			...existing,
			desiredChecked,
			updatedAt: now,
		}
		await storage.put(updated)
		return updated
	}

	const created = hydrateEntry({
		key,
		scopeKey,
		userId: scope.userId,
		householdId: scope.householdId,
		listId: item.listId,
		kind: 'check',
		itemId: item.id,
		itemSnapshot: item,
		observedVersion: item.checkVersion,
		desiredChecked,
		mutationId: makeId(),
		sent: false,
		attempts: 0,
		nextRetryAt: 0,
		createdAt: now,
		updatedAt: now,
	}) as QueuedShoppingCheck
	await storage.put(created)
	return created
}

/**
 * Queues a Shopping quick-add, deduplicating against an existing queued entry
 * for the same normalized name and horizon.
 */
export async function enqueueAddInOutbox(
	storage: ShoppingOutboxStorage,
	scope: ShoppingOutboxScope,
	{
		listId,
		name,
		quantity = null,
		unit = null,
		horizon,
		literalName = false,
		now = Date.now(),
		makeId = defaultMakeId,
	}: {
		listId: string
		name: string
		quantity?: string | null
		unit?: string | null
		horizon: ShoppingHorizon
		literalName?: boolean
		now?: number
		makeId?: () => string
	},
): Promise<QueuedShoppingAdd> {
	const scopeKey = shoppingOutboxScopeKey(scope)
	const trimmedName = name.trim()
	const trimmedQuantity = quantity?.trim() || null
	const trimmedUnit = unit?.trim() || null
	const key = shoppingAddEntryKey(scope, horizon, trimmedName)
	const existing = await storage.get(key)

	if (existing && existing.kind === 'add') {
		const updated: QueuedShoppingAdd = {
			...existing,
			name: trimmedName,
			quantity: trimmedQuantity ?? existing.quantity,
			unit: trimmedUnit ?? existing.unit,
			...(literalName ? { literalName: true } : {}),
			updatedAt: now,
		}
		await storage.put(updated)
		return updated
	}

	const created: QueuedShoppingAdd = {
		key,
		scopeKey,
		userId: scope.userId,
		householdId: scope.householdId,
		listId,
		kind: 'add',
		mutationId: makeId(),
		name: trimmedName,
		quantity: trimmedQuantity,
		unit: trimmedUnit,
		horizon,
		...(literalName ? { literalName: true } : {}),
		attempts: 0,
		nextRetryAt: 0,
		createdAt: now,
		updatedAt: now,
	}
	await storage.put(created)
	return created
}

export type ReconcileCheckResult =
	| { action: 'drop'; notice: string }
	| { action: 'satisfied'; item: DisplayShoppingItem }
	| { action: 'keep' }
	| {
			action: 'advance'
			item: DisplayShoppingItem
			entry: QueuedShoppingCheck
	  }
	| { action: 'conflict'; item: DisplayShoppingItem; notice: string }

/**
 * Reconciles a queued/uncertain Shopping check against the latest server item
 * snapshot, preserving version-conflict protection when another Household
 * member changed the row.
 */
export function reconcileCheckAgainstServer(
	entry: QueuedShoppingCheck,
	serverItem: DisplayShoppingItem | null,
	makeId: () => string = defaultMakeId,
): ReconcileCheckResult {
	if (!serverItem) {
		return {
			action: 'drop',
			notice: `${entry.itemSnapshot.name}: This item was removed.`,
		}
	}

	if (serverItem.checkVersion === entry.observedVersion) {
		if (!entry.sent && serverItem.checked === entry.desiredChecked) {
			return { action: 'satisfied', item: serverItem }
		}
		return { action: 'keep' }
	}

	if (serverItem.checkVersion > entry.observedVersion) {
		const ownCommit =
			entry.sent &&
			serverItem.checkVersion === entry.observedVersion + 1 &&
			serverItem.lastCheckMutationId === entry.mutationId &&
			serverItem.checked === entry.sentChecked

		if (ownCommit) {
			if (entry.desiredChecked === serverItem.checked) {
				return { action: 'satisfied', item: serverItem }
			}
			return {
				action: 'advance',
				item: serverItem,
				entry: {
					...entry,
					itemSnapshot: serverItem,
					observedVersion: serverItem.checkVersion,
					mutationId: makeId(),
					sent: false,
					sentChecked: undefined,
					attempts: 0,
					nextRetryAt: 0,
				},
			}
		}

		return {
			action: 'conflict',
			item: serverItem,
			notice: `${serverItem.name}: This item changed. Check its current amount before checking again.`,
		}
	}

	return { action: 'keep' }
}
