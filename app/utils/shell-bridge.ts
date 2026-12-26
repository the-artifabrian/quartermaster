import { MAX_RAW_TEXT_LENGTH } from './recipe-validation.ts'
import type { NativeTimerSnapshot, NativeTimerState } from './recipe-timers.ts'

export type { NativeTimerSnapshot, NativeTimerState }

/**
 * The Web app's side of the iOS shell bridge. The shell registers
 * `WKScriptMessageHandler`s named `haptic`, `theme`, `refresh`, `launch` and
 * `timer`; every call here checks that its handler exists, so outside the shell
 * (Safari, the Home Screen install, an older shell build) each one does
 * nothing.
 */

export type HapticKind =
	'selection' | 'light' | 'medium' | 'success' | 'warning' | 'error'

type ShellHandlerName = 'haptic' | 'theme' | 'refresh' | 'launch' | 'timer'

declare global {
	interface Window {
		webkit?: {
			messageHandlers?: Partial<
				Record<ShellHandlerName, { postMessage: (message: string) => void }>
			>
		}
		/** Epoch-ms stamps the shell injects at document start. */
		__qmShell?: { initAt: number; loadAt: number }
		/** Capability flags the shell injects at document start on every document. */
		__qmShellCapabilities?: {
			systemTimers?: boolean
			systemTimerSync?: boolean
		}
		/** Latest authoritative snapshot of active AlarmKit timers injected by the shell. */
		__qmShellTimers?: unknown
		/**
		 * A link or screenshots shared through the iOS app's own Share
		 * Extension, set by the shell on the import page it opened for them.
		 * Read once with `takeShareImport`.
		 */
		__qmShareImport?: unknown
	}
}

const HAPTIC_KINDS: ReadonlySet<string> = new Set<HapticKind>([
	'selection',
	'light',
	'medium',
	'success',
	'warning',
	'error',
])

function post(name: ShellHandlerName, message: string): boolean {
	if (typeof window === 'undefined') return false
	try {
		const handler = window.webkit?.messageHandlers?.[name]
		if (typeof handler?.postMessage !== 'function') return false
		handler.postMessage(message)
		return true
	} catch {
		// Feedback for the shell must never break the action that caused it.
		return false
	}
}

export function haptic(kind: HapticKind) {
	if (!HAPTIC_KINDS.has(kind)) return
	post('haptic', kind)
}

/** The shell sets the status bar style from this. */
export function postTheme(theme: 'light' | 'dark') {
	if (theme !== 'light' && theme !== 'dark') return
	post('theme', theme)
}

const MAX_TIMER_ID_LENGTH = 128
const MAX_TIMER_TITLE_LENGTH = 200
const MAX_TIMER_SECONDS = 86_400

export const TIMER_RESULT_EVENT = 'qm:timer-result'
export const TIMER_SYNC_EVENT = 'qm:timer-sync'

export type ShellTimerResultStatus = 'scheduled' | 'denied' | 'failed'

export type ShellTimerResult = {
	id: string
	status: ShellTimerResultStatus
}

const VALID_TIMER_RESULT_STATUSES: ReadonlySet<string> =
	new Set<ShellTimerResultStatus>(['scheduled', 'denied', 'failed'])

const VALID_NATIVE_TIMER_STATES: ReadonlySet<string> =
	new Set<NativeTimerState>(['running', 'paused', 'alerting'])

/**
 * True when running inside an iOS shell that schedules true system-managed
 * countdown timers (AlarmKit, iOS 26+) and reports results via
 * `qm:timer-result`.
 */
export function hasNativeSystemTimers(): boolean {
	if (typeof window === 'undefined') return false
	return (
		window.__qmShellCapabilities?.systemTimers === true &&
		typeof window.webkit?.messageHandlers?.timer?.postMessage === 'function'
	)
}

/**
 * True when running inside an iOS shell that supports 2-way AlarmKit sync
 * (`qm:timer-sync`) and native `pause`/`resume`/`stop` actions. Older
 * TestFlight builds (`01ccf748`) set `systemTimers: true` without this flag.
 */
export function hasNativeSystemTimerSync(): boolean {
	if (typeof window === 'undefined') return false
	return (
		hasNativeSystemTimers() &&
		window.__qmShellCapabilities?.systemTimerSync === true
	)
}

function parseNativeTimerSnapshot(value: unknown): NativeTimerSnapshot | null {
	if (typeof value !== 'object' || value === null) return null
	const record = value as Record<string, unknown>
	if (typeof record.id !== 'string' || typeof record.state !== 'string') {
		return null
	}
	const id = record.id.trim()
	if (!id || id.length > MAX_TIMER_ID_LENGTH) return null
	if (!VALID_NATIVE_TIMER_STATES.has(record.state)) return null

	const snapshot: NativeTimerSnapshot = {
		id,
		state: record.state as NativeTimerState,
	}
	if (typeof record.title === 'string') {
		const title = Array.from(record.title.trim())
			.slice(0, MAX_TIMER_TITLE_LENGTH)
			.join('')
		if (title) snapshot.title = title
	}
	if (typeof record.endsAt === 'number' && Number.isFinite(record.endsAt)) {
		snapshot.endsAt = record.endsAt
	}
	if (
		typeof record.remainingSeconds === 'number' &&
		Number.isFinite(record.remainingSeconds) &&
		record.remainingSeconds >= 0 &&
		record.remainingSeconds <= MAX_TIMER_SECONDS
	) {
		snapshot.remainingSeconds = record.remainingSeconds
	}
	if (
		typeof record.durationSeconds === 'number' &&
		Number.isFinite(record.durationSeconds) &&
		record.durationSeconds > 0 &&
		record.durationSeconds <= MAX_TIMER_SECONDS
	) {
		snapshot.durationSeconds = record.durationSeconds
	}
	return snapshot
}

function parseNativeTimerSnapshots(
	value: unknown,
): NativeTimerSnapshot[] | null {
	if (!Array.isArray(value)) return null
	const out: NativeTimerSnapshot[] = []
	for (const entry of value) {
		const parsed = parseNativeTimerSnapshot(entry)
		if (parsed) out.push(parsed)
	}
	return out
}

/** Read the latest native AlarmKit timer snapshot array, or null if absent/invalid. */
export function readShellTimers(): NativeTimerSnapshot[] | null {
	if (typeof window === 'undefined' || !('__qmShellTimers' in window)) {
		return null
	}
	return parseNativeTimerSnapshots(window.__qmShellTimers)
}

/** Listen for `qm:timer-sync` events dispatched by the iOS shell. */
export function listenForShellTimerSync(
	listener: (timers: NativeTimerSnapshot[]) => void,
) {
	if (typeof window === 'undefined') return () => {}
	const handleEvent = (event: Event) => {
		const detail = (event as CustomEvent<unknown>).detail
		if (
			typeof detail !== 'object' ||
			detail === null ||
			!('timers' in detail)
		) {
			return
		}
		const parsed = parseNativeTimerSnapshots(detail.timers)
		if (parsed !== null) listener(parsed)
	}
	window.addEventListener(TIMER_SYNC_EVENT, handleEvent)
	return () => window.removeEventListener(TIMER_SYNC_EVENT, handleEvent)
}

/** Listen for `qm:timer-result` events dispatched by the iOS shell. */
export function listenForShellTimerResult(
	listener: (result: ShellTimerResult) => void,
) {
	if (typeof window === 'undefined') return () => {}
	const handleEvent = (event: Event) => {
		const detail = (event as CustomEvent<unknown>).detail
		if (typeof detail !== 'object' || detail === null) return
		if (!('id' in detail) || !('status' in detail)) return
		if (typeof detail.id !== 'string' || typeof detail.status !== 'string') {
			return
		}
		const id = detail.id.trim()
		if (!id || !VALID_TIMER_RESULT_STATUSES.has(detail.status)) return
		listener({ id, status: detail.status as ShellTimerResultStatus })
	}
	window.addEventListener(TIMER_RESULT_EVENT, handleEvent)
	return () => window.removeEventListener(TIMER_RESULT_EVENT, handleEvent)
}

/**
 * Ask the iOS shell to schedule a system timer or local notification for a
 * cooking timer. Returns `true` when the message was posted to the `timer`
 * handler, `false` otherwise.
 */
export function scheduleShellTimer({
	id,
	title,
	seconds,
}: {
	id: string
	title: string
	seconds: number
}): boolean {
	const trimmedId = id.trim()
	const trimmedTitle = Array.from(title.trim())
		.slice(0, MAX_TIMER_TITLE_LENGTH)
		.join('')
	const roundedSeconds = Math.round(seconds)
	if (
		!trimmedId ||
		trimmedId.length > MAX_TIMER_ID_LENGTH ||
		!trimmedTitle ||
		!Number.isFinite(seconds) ||
		roundedSeconds < 1 ||
		roundedSeconds > MAX_TIMER_SECONDS
	) {
		return false
	}
	return post(
		'timer',
		JSON.stringify({
			action: 'schedule',
			id: trimmedId,
			title: trimmedTitle,
			seconds: roundedSeconds,
		}),
	)
}

function postTimerAction(
	action: 'cancel' | 'pause' | 'resume' | 'stop',
	id: string,
) {
	const trimmedId = id.trim()
	if (!trimmedId || trimmedId.length > MAX_TIMER_ID_LENGTH) return
	post('timer', JSON.stringify({ action, id: trimmedId }))
}

/** Cancel a previously scheduled iOS shell cooking timer notification. */
export function cancelShellTimer(id: string) {
	postTimerAction('cancel', id)
}

/** Pause an active iOS 26+ AlarmKit cooking timer. */
export function pauseShellTimer(id: string) {
	postTimerAction('pause', id)
}

/** Resume a paused iOS 26+ AlarmKit cooking timer. */
export function resumeShellTimer(id: string) {
	postTimerAction('resume', id)
}

/** Stop an alerting (or cancel a non-alerting) iOS 26+ AlarmKit cooking timer. */
export function stopShellTimer(id: string) {
	postTimerAction('stop', id)
}

type ShellRevalidator = {
	state: 'idle' | 'loading'
	revalidate: () => Promise<void>
}

let getRevalidator: (() => ShellRevalidator) | null = null

/**
 * Called from the hydrated root with the router's revalidator. Until then,
 * and after the root unmounts, a pull answers `done` at once.
 */
export function connectShellRefresh(get: () => ShellRevalidator) {
	getRevalidator = get
	return () => {
		if (getRevalidator === get) getRevalidator = null
	}
}

function onShellRefresh() {
	const revalidator = getRevalidator?.()
	if (!revalidator || revalidator.state !== 'idle') {
		post('refresh', 'done')
		return
	}
	revalidator.revalidate().then(
		() => post('refresh', 'done'),
		() => post('refresh', 'done'),
	)
}

/**
 * The shell dispatches `qm:refresh` on pull to refresh. Listen before
 * hydration so an early pull still gets its `done`.
 */
export function listenForShellRefresh() {
	window.addEventListener('qm:refresh', onShellRefresh)
	return () => window.removeEventListener('qm:refresh', onShellRefresh)
}

/**
 * On a cold start the shell keeps its launch screen over the web view until
 * the page has painted. Two animation frames after the entry module runs, a
 * frame with the page's content has been put on screen, so the launch screen
 * can go. Posted on every document; the shell ignores it when nothing covers
 * the page.
 */
export function reportLaunchPainted() {
	if (typeof window === 'undefined') return
	requestAnimationFrame(() => {
		requestAnimationFrame(() => post('launch', 'painted'))
	})
}

export type ShellLaunchTiming = {
	shell_init_to_load_ms: number
	shell_load_to_now_ms: number
	/**
	 * From the shell's `load()` to the document's navigation start: WebKit's
	 * processes starting and the navigation being set up. Missing when the
	 * page cannot tell.
	 */
	shell_load_to_navigation_ms?: number
	/**
	 * From navigation start to the document's first byte: the service worker
	 * booting and the document round trip. Missing when unknown.
	 */
	response_start_ms?: number
}

/** Launch timing from the shell's stamps, or null outside the shell. */
export function getShellLaunchTiming(): ShellLaunchTiming | null {
	if (typeof window === 'undefined') return null
	const stamps = window.__qmShell
	if (!stamps) return null
	const { initAt, loadAt } = stamps
	if (!Number.isFinite(initAt) || !Number.isFinite(loadAt)) return null
	const timing: ShellLaunchTiming = {
		shell_init_to_load_ms: loadAt - initAt,
		shell_load_to_now_ms: Date.now() - loadAt,
	}
	if (typeof performance === 'undefined') return timing
	const navigationAt = performance.timeOrigin
	if (Number.isFinite(navigationAt)) {
		timing.shell_load_to_navigation_ms = Math.round(navigationAt - loadAt)
	}
	const navigation =
		typeof performance.getEntriesByType === 'function'
			? (performance.getEntriesByType('navigation')[0] as
					PerformanceNavigationTiming | undefined)
			: undefined
	if (navigation && navigation.responseStart > 0) {
		timing.response_start_ms = Math.round(navigation.responseStart)
	}
	return timing
}

/**
 * The shell dispatches this on the import page after setting
 * `window.__qmShareImport` (iOS README, "Share import").
 */
export const SHARE_IMPORT_EVENT = 'qm:share-import'

/** What the iOS app's own Share Extension shared: a link, screenshots, or plain text. */
export type ShareImport =
	| { kind: 'link'; url: string }
	| { kind: 'images'; files: File[] }
	| { kind: 'text'; text: string }

/**
 * Whether the share the shell handed over still belongs here: delivered for
 * this page (`for`, the path and query it was handed to) and before its
 * `expiresAt` (epoch ms). A share handed over while the page was being left
 * must not wait for a later visit.
 */
function isShareFor(value: unknown, where: string, now: number) {
	return (
		typeof value === 'object' &&
		value !== null &&
		'for' in value &&
		value.for === where &&
		'expiresAt' in value &&
		typeof value.expiresAt === 'number' &&
		now <= value.expiresAt
	)
}

/** The page the shell hands shares to: its path and query. */
export function currentSharePage() {
	return `${window.location.pathname}${window.location.search}`
}

/**
 * Drops the handed-over share when it no longer belongs to `where`, or has
 * expired. With nothing to drop, nothing happens.
 */
export function dropStaleShareImport(where: string, now = Date.now()) {
	if (typeof window === 'undefined' || !('__qmShareImport' in window)) return
	if (!isShareFor(window.__qmShareImport, where, now)) {
		delete window.__qmShareImport
	}
}

/** Drops the handed-over share, whatever it is: its page is going away. */
export function discardShareImport() {
	if (typeof window === 'undefined') return
	delete window.__qmShareImport
}

/**
 * The share the shell handed over to `where`, or null. Each delivery is read
 * once: the value is cleared whatever it holds, so a later visit to the same
 * page waits for a tap. Only the shell sets it; nothing in a URL or in storage
 * reaches it. One handed to another page, or expired, counts as none.
 * Screenshots count only as 1 to `maxImages` files.
 */
export function takeShareImport(
	maxImages: number,
	where: string,
	now = Date.now(),
	maxTextLength = MAX_RAW_TEXT_LENGTH,
): ShareImport | null {
	if (typeof window === 'undefined' || !('__qmShareImport' in window)) {
		return null
	}
	const value = window.__qmShareImport
	delete window.__qmShareImport
	if (!isShareFor(value, where, now)) return null
	if (typeof value !== 'object' || value === null) return null
	if ('url' in value && typeof value.url === 'string') {
		return { kind: 'link', url: value.url }
	}
	if ('files' in value && Array.isArray(value.files)) {
		const files: unknown[] = value.files
		if (
			files.length >= 1 &&
			files.length <= maxImages &&
			files.every((file) => file instanceof File)
		) {
			return { kind: 'images', files: files as File[] }
		}
	}
	if (
		'text' in value &&
		typeof value.text === 'string' &&
		value.text.trim().length > 0 &&
		value.text.length <= maxTextLength
	) {
		return { kind: 'text', text: value.text }
	}
	return null
}
