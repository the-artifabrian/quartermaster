import { getHouseholdClientId } from '#app/utils/household-client.tsx'
import { loaderCache } from '#app/utils/loader-cache.ts'
import { type ShoppingHorizon } from '#app/utils/shopping-horizon.ts'
import { type DisplayShoppingItem } from '#app/utils/shopping-optimistic.ts'
import {
	clearAllOutbox,
	computeRetryBackoffMs,
	createIndexedDbOutboxStorage,
	enqueueAddInOutbox,
	listOutboxEntries,
	type QueuedShoppingAdd,
	type QueuedShoppingCheck,
	reconcileCheckAgainstServer,
	shoppingCheckEntryKey,
	shoppingOutboxScopeKey,
	type ShoppingOutboxScope,
	type ShoppingOutboxStorage,
} from '#app/utils/shopping-outbox.ts'

const REQUEST_TIMEOUT_MS = 8_000

export type ShoppingCheckStatus = 'queued' | 'saving' | 'reconciling' | 'failed'

export type FlushReason = 'online' | 'visibility' | 'hydrate' | 'manual'

type CheckResponse = {
	status: 'success' | 'conflict' | 'missing' | 'denied' | 'invalid'
	item?: DisplayShoppingItem
}

type FlushedAddItem = {
	id: string
	name: string
	quantity: string | null
	unit: string | null
	checkVersion: number
}

export type AddFlushedPayload = {
	key: string
	item?: FlushedAddItem
}

type AddResponse = {
	status: 'success' | 'moved' | 'already_on_list' | 'denied' | 'invalid'
	item?: FlushedAddItem
}

type CheckStateEntry = {
	entry: QueuedShoppingCheck
	status: ShoppingCheckStatus
	running: boolean
	controller?: AbortController
}

type AddStateEntry = {
	entry: QueuedShoppingAdd
	status: 'queued' | 'saving' | 'failed'
	running: boolean
	controller?: AbortController
}

function makeMutationId(): string {
	if (
		typeof crypto !== 'undefined' &&
		typeof crypto.randomUUID === 'function'
	) {
		return crypto.randomUUID()
	}
	return `mut-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

export type ShoppingOutboxManagerOptions = {
	storage: ShoppingOutboxStorage
	fetchImpl?: typeof fetch
	clearLoaderCache: () => void
	isOnline?: () => boolean
	isHidden?: () => boolean
	now?: () => number
	getOriginClientId?: () => string
}

export function createShoppingOutboxManager({
	storage,
	fetchImpl = (...args) => fetch(...args),
	clearLoaderCache,
	isOnline = () =>
		typeof navigator === 'undefined' ? true : navigator.onLine !== false,
	isHidden = () => (typeof document === 'undefined' ? false : document.hidden),
	now = () => Date.now(),
	getOriginClientId = getHouseholdClientId,
}: ShoppingOutboxManagerOptions) {
	let scope: ShoppingOutboxScope | null = null
	let scopeKey: string | null = null
	let scopeEpoch = 0
	let activeListId: string | null = null
	let version = 0

	const checks = new Map<string, CheckStateEntry>()
	const adds = new Map<string, AddStateEntry>()
	const confirmed = new Map<string, DisplayShoppingItem | null>()
	const notices = new Map<string, { message: string; listId: string }>()
	const listeners = new Set<() => void>()
	const addFlushedListeners = new Set<(payload: AddFlushedPayload) => void>()
	let storageChain: Promise<void> = Promise.resolve()

	function emit() {
		version++
		for (const listener of listeners) listener()
	}

	function notifyAddFlushed(payload: AddFlushedPayload) {
		for (const listener of addFlushedListeners) listener(payload)
	}

	function abortAll() {
		for (const state of checks.values()) state.controller?.abort()
		for (const state of adds.values()) state.controller?.abort()
	}

	function queuePersist<T>(op: () => Promise<T>): Promise<T> {
		const next = storageChain.then(op, op)
		storageChain = next.then(
			() => undefined,
			() => undefined,
		)
		return next
	}

	function queueCheckPersist(_key: string, op: () => Promise<void>) {
		return queuePersist(op)
	}

	function isCheckStillActive(
		itemId: string,
		state: CheckStateEntry,
		epoch: number,
	) {
		return epoch === scopeEpoch && checks.get(itemId) === state
	}

	function isAddStillActive(key: string, state: AddStateEntry, epoch: number) {
		return epoch === scopeEpoch && adds.get(key) === state
	}

	async function sendCheckRequest(
		state: CheckStateEntry,
		sent?: {
			checked: boolean
			observedVersion: number
			mutationId: string
		},
	): Promise<CheckResponse> {
		const controller = new AbortController()
		state.controller = controller
		const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
		// Shopping writes outside the Router drop only in-memory loaderCache
		// (preserving unrelated offline .data fallbacks in the service worker).
		if (sent) clearLoaderCache()
		try {
			const response = await fetchImpl(
				`/resources/shopping-check?itemId=${encodeURIComponent(state.entry.itemId)}`,
				{
					method: sent ? 'POST' : 'GET',
					cache: 'no-store',
					redirect: 'error',
					signal: controller.signal,
					...(sent
						? {
								body: new URLSearchParams({
									itemId: state.entry.itemId,
									checked: String(sent.checked),
									observedVersion: String(sent.observedVersion),
									mutationId: sent.mutationId,
									originClientId: getOriginClientId(),
								}),
							}
						: {}),
				},
			)
			if (response.status >= 500) throw new Error('Shopping is unavailable')
			const result = (await response.json()) as CheckResponse
			if (result.item) result.item.createdAt = new Date(result.item.createdAt)
			return result
		} finally {
			clearTimeout(timeout)
			if (sent) clearLoaderCache()
		}
	}

	async function finishCheck(
		state: CheckStateEntry,
		epoch: number,
		item: DisplayShoppingItem | null,
		notice?: string,
	) {
		if (!isCheckStillActive(state.entry.itemId, state, epoch)) return
		confirmed.set(state.entry.itemId, item)
		checks.delete(state.entry.itemId)
		if (notice)
			notices.set(state.entry.itemId, {
				message: `${state.entry.itemSnapshot.name}: ${notice}`,
				listId: state.entry.listId,
			})
		await queueCheckPersist(state.entry.key, () =>
			storage.delete(state.entry.key),
		)
		emit()
	}

	async function runCheck(
		state: CheckStateEntry,
		reconcileFirst: boolean,
	): Promise<void> {
		if (state.running) return
		const epoch = scopeEpoch
		if (!isOnline()) {
			state.status = 'queued'
			emit()
			return
		}

		state.running = true
		state.status = reconcileFirst ? 'reconciling' : 'saving'
		emit()

		let retries = 0
		let reconcile = reconcileFirst

		try {
			while (isCheckStillActive(state.entry.itemId, state, epoch)) {
				const sent = {
					checked: state.entry.sent
						? (state.entry.sentChecked ?? state.entry.desiredChecked)
						: state.entry.desiredChecked,
					observedVersion: state.entry.observedVersion,
					mutationId: state.entry.mutationId,
				}
				let result: CheckResponse

				if (reconcile) {
					state.status = 'reconciling'
					emit()
					result = await sendCheckRequest(state)
				} else {
					if (isHidden()) throw new Error('Page is inactive')
					if (!isOnline()) {
						state.status = 'queued'
						emit()
						return
					}
					state.entry = {
						...state.entry,
						sent: true,
						sentChecked: sent.checked,
						updatedAt: now(),
					}
					await queueCheckPersist(state.entry.key, () =>
						storage.put(state.entry),
					)
					if (!isCheckStillActive(state.entry.itemId, state, epoch)) return

					state.status = 'saving'
					emit()
					try {
						result = await sendCheckRequest(state, sent)
					} catch {
						if (!isCheckStillActive(state.entry.itemId, state, epoch)) return
						if (!isOnline()) {
							state.status = 'queued'
							emit()
							return
						}
						// Uncertain write: always read current server state before replaying.
						reconcile = true
						continue
					}
				}

				if (!isCheckStillActive(state.entry.itemId, state, epoch)) return

				if (
					result.status === 'missing' ||
					result.status === 'denied' ||
					result.status === 'invalid'
				) {
					await finishCheck(
						state,
						epoch,
						result.status === 'missing' ? null : state.entry.itemSnapshot,
						result.status === 'missing'
							? 'This item was removed.'
							: 'Couldn’t confirm this check. Reload Shopping to continue.',
					)
					return
				}

				if (!result.item) throw new Error('Invalid Shopping response')

				const known = confirmed.get(state.entry.itemId)
				const current =
					known && known.checkVersion > result.item.checkVersion
						? known
						: result.item

				const ownCommit =
					current.checkVersion === sent.observedVersion + 1 &&
					current.lastCheckMutationId === sent.mutationId &&
					current.checked === sent.checked
				const unchanged = current.checkVersion === sent.observedVersion

				if (
					result.status !== 'conflict' &&
					(ownCommit || (unchanged && current.checked === sent.checked))
				) {
					confirmed.set(current.id, current)
					if (state.entry.desiredChecked === current.checked) {
						await finishCheck(state, epoch, current)
						return
					}
					// Rapid taps coalesce onto the confirmed version with a fresh mutationId.
					state.entry = {
						...state.entry,
						itemSnapshot: current,
						observedVersion: current.checkVersion,
						mutationId: makeMutationId(),
						sent: false,
						sentChecked: undefined,
						attempts: 0,
						nextRetryAt: 0,
						updatedAt: now(),
					}
					await queueCheckPersist(state.entry.key, () =>
						storage.put(state.entry),
					)
					reconcile = false
					retries = 0
					continue
				}

				if (reconcile && unchanged && retries < 1 && !isHidden()) {
					retries++
					reconcile = false
					continue
				}

				if (unchanged && reconcile) throw new Error('Retry limit reached')

				await finishCheck(
					state,
					epoch,
					current,
					'This item changed. Check its current amount before checking again.',
				)
				return
			}
		} catch {
			if (!isCheckStillActive(state.entry.itemId, state, epoch)) return
			if (!isOnline()) {
				state.status = 'queued'
			} else {
				const attempts = state.entry.attempts + 1
				state.entry = {
					...state.entry,
					attempts,
					nextRetryAt: now() + computeRetryBackoffMs(attempts),
					updatedAt: now(),
				}
				state.status = 'failed'
				await queueCheckPersist(state.entry.key, () => storage.put(state.entry))
			}
		} finally {
			state.running = false
			if (isCheckStillActive(state.entry.itemId, state, epoch)) emit()
		}
	}

	async function runAdd(state: AddStateEntry): Promise<void> {
		if (state.running) return
		const epoch = scopeEpoch
		if (!isOnline()) {
			state.status = 'queued'
			emit()
			return
		}
		if (isHidden()) return

		state.running = true
		state.status = 'saving'
		emit()

		const controller = new AbortController()
		state.controller = controller
		const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
		clearLoaderCache()
		try {
			const body = new URLSearchParams({
				name: state.entry.name,
				horizon: state.entry.horizon,
				originClientId: getOriginClientId(),
			})
			if (state.entry.quantity) body.set('quantity', state.entry.quantity)
			if (state.entry.unit) body.set('unit', state.entry.unit)
			if (state.entry.literalName) body.set('literalName', 'true')

			const response = await fetchImpl('/resources/shopping-add', {
				method: 'POST',
				cache: 'no-store',
				redirect: 'error',
				signal: controller.signal,
				body,
			})
			if (response.status >= 500) throw new Error('Shopping is unavailable')
			const result = (await response.json()) as AddResponse

			if (!isAddStillActive(state.entry.key, state, epoch)) return

			if (
				result.status === 'success' ||
				result.status === 'moved' ||
				result.status === 'already_on_list'
			) {
				adds.delete(state.entry.key)
				await queuePersist(() => storage.delete(state.entry.key))
				emit()
				notifyAddFlushed({ key: state.entry.key, item: result.item })
				return
			}

			// Invalid or denied: drop so it doesn't loop forever.
			adds.delete(state.entry.key)
			await queuePersist(() => storage.delete(state.entry.key))
			notices.set(state.entry.key, {
				message: `${state.entry.name}: Couldn’t add this item. Reload Shopping to continue.`,
				listId: state.entry.listId,
			})
			emit()
		} catch {
			if (!isAddStillActive(state.entry.key, state, epoch)) return
			if (!isOnline()) {
				state.status = 'queued'
			} else {
				const attempts = state.entry.attempts + 1
				state.entry = {
					...state.entry,
					attempts,
					nextRetryAt: now() + computeRetryBackoffMs(attempts),
					updatedAt: now(),
				}
				state.status = 'failed'
				await queuePersist(() => storage.put(state.entry))
			}
		} finally {
			clearTimeout(timeout)
			clearLoaderCache()
			state.running = false
			if (isAddStillActive(state.entry.key, state, epoch)) emit()
		}
	}

	async function flush({ reason }: { reason: FlushReason }) {
		if (!scope || !isOnline()) return
		const epoch = scopeEpoch
		const bypassBackoff = reason === 'online' || reason === 'manual'
		const currentNow = now()

		const checkTasks: Promise<void>[] = []
		for (const state of checks.values()) {
			if (state.running) continue
			if (!bypassBackoff && currentNow < state.entry.nextRetryAt) continue
			checkTasks.push(
				runCheck(state, state.entry.sent || state.status === 'failed'),
			)
		}

		const addTasks: Promise<void>[] = []
		for (const state of adds.values()) {
			if (state.running) continue
			if (!bypassBackoff && currentNow < state.entry.nextRetryAt) continue
			addTasks.push(runAdd(state))
		}

		await Promise.all([...checkTasks, ...addTasks])
		if (epoch !== scopeEpoch) return
	}

	async function setScope(nextScope: ShoppingOutboxScope | null) {
		const nextKey = nextScope ? shoppingOutboxScopeKey(nextScope) : null
		if (nextKey === scopeKey) return
		scopeEpoch++
		const epoch = scopeEpoch
		abortAll()
		checks.clear()
		adds.clear()
		confirmed.clear()
		notices.clear()
		scope = nextScope
		scopeKey = nextKey
		emit()

		if (!nextScope) return

		const stored = await queuePersist(() =>
			listOutboxEntries(storage, nextScope),
		)
		if (epoch !== scopeEpoch) return

		for (const entry of stored) {
			if (entry.kind === 'check') {
				if (!checks.has(entry.itemId)) {
					checks.set(entry.itemId, {
						entry,
						status: isOnline() ? 'queued' : 'queued',
						running: false,
					})
				}
			} else if (!adds.has(entry.key)) {
				adds.set(entry.key, {
					entry,
					status: 'queued',
					running: false,
				})
			}
		}
		emit()

		if (isOnline() && stored.length > 0) {
			await flush({ reason: 'hydrate' })
		}
	}

	async function clearOnLogout() {
		scopeEpoch++
		abortAll()
		checks.clear()
		adds.clear()
		confirmed.clear()
		notices.clear()
		scope = null
		scopeKey = null
		activeListId = null
		emit()
		await queuePersist(() => clearAllOutbox(storage))
	}

	function setActiveListId(listId: string) {
		activeListId = listId
	}

	function reconcileServerItems(
		listId: string,
		serverItems: DisplayShoppingItem[],
	) {
		const ids = new Set(serverItems.map((item) => item.id))
		let changed = false

		for (const id of confirmed.keys()) {
			if (!ids.has(id) && !checks.has(id)) {
				confirmed.delete(id)
			}
		}

		for (const item of serverItems) {
			const known = confirmed.get(item.id)
			if (
				known === undefined ||
				(known && item.checkVersion >= known.checkVersion)
			) {
				confirmed.set(item.id, item)
			}
		}

		for (const [id, state] of checks) {
			if (state.entry.listId !== listId || state.running) continue
			const serverItem = ids.has(id) ? (confirmed.get(id) ?? null) : null
			const result = reconcileCheckAgainstServer(
				state.entry,
				serverItem,
				makeMutationId,
			)
			if (result.action === 'drop' || result.action === 'conflict') {
				checks.delete(id)
				if (result.action === 'conflict') confirmed.set(id, result.item)
				notices.set(id, {
					message: result.notice,
					listId: state.entry.listId,
				})
				void queueCheckPersist(state.entry.key, () =>
					storage.delete(state.entry.key),
				)
				changed = true
			} else if (result.action === 'satisfied') {
				checks.delete(id)
				confirmed.set(id, result.item)
				void queueCheckPersist(state.entry.key, () =>
					storage.delete(state.entry.key),
				)
				changed = true
			} else if (result.action === 'advance') {
				state.entry = result.entry
				confirmed.set(id, result.item)
				void queueCheckPersist(state.entry.key, () => storage.put(state.entry))
				changed = true
			}
		}

		if (changed) emit()
	}

	function toggleCheck(item: DisplayShoppingItem) {
		if (
			!scope ||
			item.id.startsWith('optimistic:') ||
			item.id.startsWith('queued:')
		) {
			return
		}
		notices.delete(item.id)
		const existing = checks.get(item.id)

		if (existing) {
			const nextDesired = !existing.entry.desiredChecked
			if (
				!existing.entry.sent &&
				existing.entry.itemSnapshot.checked === nextDesired
			) {
				checks.delete(item.id)
				void queueCheckPersist(existing.entry.key, () =>
					storage.delete(existing.entry.key),
				)
				emit()
				return
			}
			existing.entry = {
				...existing.entry,
				desiredChecked: nextDesired,
				updatedAt: now(),
			}
			void queueCheckPersist(existing.entry.key, () =>
				storage.put(existing.entry),
			)
			if (isOnline()) {
				if (!existing.running) {
					void runCheck(
						existing,
						existing.status === 'failed' || existing.entry.sent,
					)
				}
			} else {
				existing.status = 'queued'
			}
			emit()
			return
		}

		const snapshot = confirmed.get(item.id) ?? item
		const entry: QueuedShoppingCheck = {
			key: shoppingCheckEntryKey(scope, item.id),
			scopeKey: shoppingOutboxScopeKey(scope),
			userId: scope.userId,
			householdId: scope.householdId,
			listId: snapshot.listId || activeListId || item.listId,
			kind: 'check',
			itemId: item.id,
			itemSnapshot: {
				...snapshot,
				createdAt: new Date(snapshot.createdAt),
				display: { ...snapshot.display },
			},
			observedVersion: snapshot.checkVersion,
			desiredChecked: !item.checked,
			mutationId: makeMutationId(),
			sent: false,
			attempts: 0,
			nextRetryAt: 0,
			createdAt: now(),
			updatedAt: now(),
		}
		const state: CheckStateEntry = {
			entry,
			status: isOnline() ? 'saving' : 'queued',
			running: false,
		}
		checks.set(item.id, state)
		void queueCheckPersist(entry.key, () => storage.put(entry))
		clearLoaderCache()
		emit()

		if (isOnline()) {
			void runCheck(state, false)
		}
	}

	function retryCheck(itemId: string) {
		const state = checks.get(itemId)
		if (!state) return
		void runCheck(state, state.entry.sent || state.status === 'failed')
	}

	async function enqueueAdd({
		listId,
		name,
		quantity = null,
		unit = null,
		horizon,
		literalName = false,
		flushImmediately = true,
	}: {
		listId: string
		name: string
		quantity?: string | null
		unit?: string | null
		horizon: ShoppingHorizon
		literalName?: boolean
		flushImmediately?: boolean
	}): Promise<QueuedShoppingAdd> {
		if (!scope) {
			throw new Error('Cannot queue Shopping add while signed out')
		}
		const capturedScope = scope
		const epoch = scopeEpoch
		const entry = await queuePersist(() =>
			enqueueAddInOutbox(storage, capturedScope, {
				listId: listId || activeListId || '',
				name,
				quantity,
				unit,
				horizon,
				literalName,
				now: now(),
				makeId: makeMutationId,
			}),
		)
		if (epoch !== scopeEpoch) {
			await queuePersist(() => storage.delete(entry.key))
			return entry
		}
		const existing = adds.get(entry.key)
		if (existing?.running) {
			// Do not overwrite an in-flight POST entry; keep it active so its
			// settlement cleans up storage and takeBackQueuedAdd cannot race it.
			return existing.entry
		}
		const state: AddStateEntry = {
			entry,
			status: 'queued',
			running: false,
		}
		adds.set(entry.key, state)
		clearLoaderCache()
		emit()

		if (flushImmediately && isOnline()) {
			void runAdd(state)
		}
		return entry
	}

	async function takeBackQueuedAdd(key: string): Promise<boolean> {
		const state = adds.get(key)
		if (!state || state.running) return false
		adds.delete(key)
		await queuePersist(() => storage.delete(key))
		emit()
		return true
	}

	return {
		subscribe(listener: () => void) {
			listeners.add(listener)
			return () => {
				listeners.delete(listener)
			}
		},
		onAddFlushed(listener: (payload: AddFlushedPayload) => void) {
			addFlushedListeners.add(listener)
			return () => {
				addFlushedListeners.delete(listener)
			}
		},
		getVersion: () => version,
		getScope: () => scope,
		setScope,
		clearOnLogout,
		setActiveListId,
		reconcileServerItems,
		toggleCheck,
		retryCheck,
		enqueueAdd,
		takeBackQueuedAdd,
		flush,
		getCheckState: (itemId: string) => checks.get(itemId)?.status,
		getPendingCheckIds(listId: string): string[] {
			const ids: string[] = []
			for (const state of checks.values()) {
				if (state.entry.listId === listId) ids.push(state.entry.itemId)
			}
			return ids
		},
		getPendingChecks(listId: string): Array<{
			entry: QueuedShoppingCheck
			status: ShoppingCheckStatus
		}> {
			const out: Array<{
				entry: QueuedShoppingCheck
				status: ShoppingCheckStatus
			}> = []
			for (const state of checks.values()) {
				if (state.entry.listId === listId) {
					out.push({ entry: state.entry, status: state.status })
				}
			}
			return out
		},
		getConfirmedItem: (itemId: string) => confirmed.get(itemId),
		hasConfirmedItem: (itemId: string) => confirmed.has(itemId),
		getQueuedAdds(listId: string): QueuedShoppingAdd[] {
			const out: QueuedShoppingAdd[] = []
			for (const state of adds.values()) {
				if (!listId || !state.entry.listId || state.entry.listId === listId) {
					out.push(state.entry)
				}
			}
			return out
		},
		getNotices(listId?: string): string[] {
			if (!listId) return [...notices.values()].map((entry) => entry.message)
			const out: string[] = []
			for (const entry of notices.values()) {
				if (!entry.listId || entry.listId === listId) out.push(entry.message)
			}
			return out
		},
		clearNotices(listId?: string) {
			let changed = false
			for (const [key, entry] of notices) {
				if (!listId || !entry.listId || entry.listId === listId) {
					notices.delete(key)
					changed = true
				}
			}
			if (changed) emit()
		},
	}
}

export const shoppingOutboxManager = createShoppingOutboxManager({
	storage: createIndexedDbOutboxStorage(),
	clearLoaderCache: () => loaderCache.clear(),
})
