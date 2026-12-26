/**
 * @vitest-environment jsdom
 */
import { expect, test, vi } from 'vitest'
import {
	cancelShellTimer,
	connectShellRefresh,
	discardShareImport,
	dropStaleShareImport,
	getShellLaunchTiming,
	haptic,
	type HapticKind,
	hasNativeSystemTimers,
	hasNativeSystemTimerSync,
	listenForShellRefresh,
	listenForShellTimerResult,
	listenForShellTimerSync,
	pauseShellTimer,
	postTheme,
	readShellTimers,
	reportLaunchPainted,
	resumeShellTimer,
	scheduleShellTimer,
	type ShellTimerResult,
	stopShellTimer,
	takeShareImport,
	TIMER_RESULT_EVENT,
	TIMER_SYNC_EVENT,
} from './shell-bridge.ts'
import { MAX_RAW_TEXT_LENGTH } from './recipe-validation.ts'

type Handler = { postMessage: (message: unknown) => void }

function installHandlers(handlers: Record<string, Handler | undefined>) {
	window.webkit = { messageHandlers: handlers } as Window['webkit']
}

function recordingHandler() {
	const messages: unknown[] = []
	return {
		messages,
		handler: { postMessage: (m: unknown) => messages.push(m) },
	}
}

// Every test starts outside the shell and leaves no shell globals behind.
function shellGlobals() {
	return {
		[Symbol.dispose]() {
			vi.unstubAllGlobals()
			vi.restoreAllMocks()
			delete window.webkit
			delete window.__qmShell
			delete window.__qmShellCapabilities
			delete window.__qmShareImport
			vi.useRealTimers()
		},
	}
}

// --- haptic -----------------------------------------------------------------

test('does nothing in a browser, which has no webkit object', () => {
	using _globals = shellGlobals()
	expect(() => haptic('selection')).not.toThrow()
})

test('does nothing when webkit has no message handlers', () => {
	using _globals = shellGlobals()
	window.webkit = {} as Window['webkit']
	expect(() => haptic('selection')).not.toThrow()
})

test('does nothing when the shell build has no haptic handler', () => {
	using _globals = shellGlobals()
	const theme = recordingHandler()
	installHandlers({ theme: theme.handler })
	expect(() => haptic('success')).not.toThrow()
	expect(theme.messages).toEqual([])
})

test('does nothing when the handler has no postMessage', () => {
	using _globals = shellGlobals()
	installHandlers({ haptic: {} as Handler })
	expect(() => haptic('selection')).not.toThrow()
})

test('swallows a postMessage that throws, so a haptic never breaks a Shopping check', () => {
	using _globals = shellGlobals()
	installHandlers({
		haptic: {
			postMessage: () => {
				throw new Error('handler gone')
			},
		},
	})
	expect(() => haptic('selection')).not.toThrow()
})

test('drops an unknown kind instead of posting it', () => {
	using _globals = shellGlobals()
	const recorded = recordingHandler()
	installHandlers({ haptic: recorded.handler })
	haptic('heavy' as HapticKind)
	expect(recorded.messages).toEqual([])
})

test('posts a known kind once, to the haptic handler only', () => {
	using _globals = shellGlobals()
	const hapticHandler = recordingHandler()
	const theme = recordingHandler()
	installHandlers({ haptic: hapticHandler.handler, theme: theme.handler })
	haptic('warning')
	expect(hapticHandler.messages).toEqual(['warning'])
	expect(theme.messages).toEqual([])
})

test('does nothing during a server render, where there is no window', () => {
	using _globals = shellGlobals()
	vi.stubGlobal('window', undefined)
	expect(() => haptic('selection')).not.toThrow()
})

// --- theme ------------------------------------------------------------------

test('posts a resolved theme to the theme handler', () => {
	using _globals = shellGlobals()
	const recorded = recordingHandler()
	installHandlers({ theme: recorded.handler })
	postTheme('dark')
	postTheme('light')
	expect(recorded.messages).toEqual(['dark', 'light'])
})

test('never posts an unresolved preference such as system', () => {
	using _globals = shellGlobals()
	const recorded = recordingHandler()
	installHandlers({ theme: recorded.handler })
	postTheme('system' as 'light')
	postTheme(undefined as unknown as 'light')
	expect(recorded.messages).toEqual([])
})

// --- pull to refresh --------------------------------------------------------

function deferred() {
	let resolve!: () => void
	let reject!: (error: unknown) => void
	const promise = new Promise<void>((res, rej) => {
		resolve = res
		reject = rej
	})
	return { promise, resolve, reject }
}

function setUpRefresh() {
	const refresh = recordingHandler()
	installHandlers({ refresh: refresh.handler })
	const stopListening = listenForShellRefresh()
	return {
		messages: refresh.messages,
		pull: () => window.dispatchEvent(new CustomEvent('qm:refresh')),
		[Symbol.dispose]: stopListening,
	}
}

test('answers done at once when the page has not hydrated yet', () => {
	using _globals = shellGlobals()
	using refresh = setUpRefresh()
	refresh.pull()
	expect(refresh.messages).toEqual(['done'])
})

test('answers done at once when a revalidation is already in flight', () => {
	using _globals = shellGlobals()
	using refresh = setUpRefresh()
	const revalidate = vi.fn(() => Promise.resolve())
	const disconnect = connectShellRefresh(() => ({
		state: 'loading',
		revalidate,
	}))
	refresh.pull()
	expect(refresh.messages).toEqual(['done'])
	expect(revalidate).not.toHaveBeenCalled()
	disconnect()
})

test('revalidates and answers done only once the revalidation settles', async () => {
	using _globals = shellGlobals()
	using refresh = setUpRefresh()
	const pending = deferred()
	const revalidate = vi.fn(() => pending.promise)
	const disconnect = connectShellRefresh(() => ({ state: 'idle', revalidate }))
	refresh.pull()
	expect(revalidate).toHaveBeenCalledTimes(1)
	await Promise.resolve()
	expect(refresh.messages).toEqual([])
	pending.resolve()
	await vi.waitFor(() => expect(refresh.messages).toEqual(['done']))
	disconnect()
})

test('still answers done when the revalidation fails', async () => {
	using _globals = shellGlobals()
	using refresh = setUpRefresh()
	const pending = deferred()
	const disconnect = connectShellRefresh(() => ({
		state: 'idle',
		revalidate: () => pending.promise,
	}))
	refresh.pull()
	pending.reject(new Error('offline'))
	await vi.waitFor(() => expect(refresh.messages).toEqual(['done']))
	disconnect()
})

test('answers done at once again after the root unmounts', () => {
	using _globals = shellGlobals()
	using refresh = setUpRefresh()
	const revalidate = vi.fn(() => Promise.resolve())
	const disconnect = connectShellRefresh(() => ({ state: 'idle', revalidate }))
	disconnect()
	refresh.pull()
	expect(refresh.messages).toEqual(['done'])
	expect(revalidate).not.toHaveBeenCalled()
})

// --- launch timing ----------------------------------------------------------

test('reports no shell timing in a browser', () => {
	using _globals = shellGlobals()
	expect(getShellLaunchTiming()).toBeNull()
})

test('reports no shell timing when the shell sent a malformed stamp', () => {
	using _globals = shellGlobals()
	window.__qmShell = { initAt: 1000 } as Window['__qmShell']
	expect(getShellLaunchTiming()).toBeNull()
	window.__qmShell = {
		initAt: '1000',
		loadAt: 1200,
	} as unknown as Window['__qmShell']
	expect(getShellLaunchTiming()).toBeNull()
	window.__qmShell = { initAt: Number.NaN, loadAt: 1200 }
	expect(getShellLaunchTiming()).toBeNull()
})

function navigationEntry(responseStart: number) {
	return [{ responseStart } as PerformanceNavigationTiming]
}

test('measures shell init to load, load to now, load to navigation and the first byte', () => {
	using _globals = shellGlobals()
	vi.useFakeTimers({ now: 5000 })
	vi.spyOn(performance, 'timeOrigin', 'get').mockReturnValue(2100.4)
	vi.spyOn(performance, 'getEntriesByType').mockReturnValue(
		navigationEntry(118.6),
	)
	window.__qmShell = { initAt: 1000, loadAt: 1800 }
	expect(getShellLaunchTiming()).toEqual({
		shell_init_to_load_ms: 800,
		shell_load_to_now_ms: 3200,
		shell_load_to_navigation_ms: 300,
		response_start_ms: 119,
	})
})

test('leaves out the navigation stamps the page does not have', () => {
	using _globals = shellGlobals()
	vi.useFakeTimers({ now: 5000 })
	vi.spyOn(performance, 'timeOrigin', 'get').mockReturnValue(Number.NaN)
	vi.spyOn(performance, 'getEntriesByType').mockReturnValue([])
	window.__qmShell = { initAt: 1000, loadAt: 1800 }
	expect(getShellLaunchTiming()).toEqual({
		shell_init_to_load_ms: 800,
		shell_load_to_now_ms: 3200,
	})
})

test('leaves out a first byte of zero, which means the timing was withheld', () => {
	using _globals = shellGlobals()
	vi.useFakeTimers({ now: 5000 })
	vi.spyOn(performance, 'timeOrigin', 'get').mockReturnValue(2000)
	vi.spyOn(performance, 'getEntriesByType').mockReturnValue(navigationEntry(0))
	window.__qmShell = { initAt: 1000, loadAt: 1800 }
	expect(getShellLaunchTiming()).not.toHaveProperty('response_start_ms')
})

// --- launch painted ---------------------------------------------------------

// A hand-driven requestAnimationFrame: each flush runs the callbacks queued
// so far, the way one frame would.
function fakeFrames() {
	let queue: FrameRequestCallback[] = []
	vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
		queue.push(callback)
		return queue.length
	})
	return {
		flush() {
			const callbacks = queue
			queue = []
			for (const callback of callbacks) callback(performance.now())
		},
	}
}

test('does nothing in a browser, which has no launch handler', () => {
	using _globals = shellGlobals()
	const frames = fakeFrames()
	expect(() => reportLaunchPainted()).not.toThrow()
	frames.flush()
	frames.flush()
})

test('reports painted once, and only after two frames', () => {
	using _globals = shellGlobals()
	const frames = fakeFrames()
	const launch = recordingHandler()
	installHandlers({ launch: launch.handler })
	reportLaunchPainted()
	frames.flush()
	expect(launch.messages).toEqual([])
	frames.flush()
	expect(launch.messages).toEqual(['painted'])
	frames.flush()
	expect(launch.messages).toEqual(['painted'])
})

// --- share import -----------------------------------------------------------

test('takes a matching link share once and clears it (backward compat)', () => {
	using _globals = shellGlobals()
	const where = '/recipes/import?url=https%3A%2F%2Fexample.com%2Frecipe'
	window.__qmShareImport = {
		url: 'https://example.com/recipe',
		for: where,
		expiresAt: 10_000,
	}
	expect(takeShareImport(5, where, 5_000)).toEqual({
		kind: 'link',
		url: 'https://example.com/recipe',
	})
	expect('__qmShareImport' in window).toBe(false)
	expect(takeShareImport(5, where, 5_000)).toBeNull()
})

test('takes valid screenshot files up to maxImages and rejects invalid counts (backward compat)', () => {
	using _globals = shellGlobals()
	const where = '/recipes/import'
	const file = new File(['abc'], 'Screenshot 1.jpg', { type: 'image/jpeg' })
	window.__qmShareImport = { files: [file], for: where, expiresAt: 10_000 }
	expect(takeShareImport(5, where, 5_000)).toEqual({
		kind: 'images',
		files: [file],
	})

	window.__qmShareImport = {
		files: Array.from({ length: 6 }, () => file),
		for: where,
		expiresAt: 10_000,
	}
	expect(takeShareImport(5, where, 5_000)).toBeNull()
	expect('__qmShareImport' in window).toBe(false)
})

test('takes non-blank plain text share up to MAX_RAW_TEXT_LENGTH once', () => {
	using _globals = shellGlobals()
	const where = '/recipes/import'
	const text = 'Pancakes\n1 cup flour\n1 egg\nCook on griddle.'
	window.__qmShareImport = { text, for: where, expiresAt: 10_000 }
	expect(takeShareImport(5, where, 5_000)).toEqual({ kind: 'text', text })
	expect('__qmShareImport' in window).toBe(false)
	expect(takeShareImport(5, where, 5_000)).toBeNull()

	const exact = 'a'.repeat(MAX_RAW_TEXT_LENGTH)
	window.__qmShareImport = { text: exact, for: where, expiresAt: 10_000 }
	expect(takeShareImport(5, where, 5_000)).toEqual({
		kind: 'text',
		text: exact,
	})
})

test('rejects blank, whitespace-only, oversized, and non-string text shares', () => {
	using _globals = shellGlobals()
	const where = '/recipes/import'
	for (const bad of [
		'',
		'   \n\t  ',
		'x'.repeat(MAX_RAW_TEXT_LENGTH + 1),
		123,
		null,
		['recipe'],
		{ value: 'recipe' },
	]) {
		window.__qmShareImport = { text: bad, for: where, expiresAt: 10_000 }
		expect(takeShareImport(5, where, 5_000)).toBeNull()
		expect('__qmShareImport' in window).toBe(false)
	}
})

test('drops stale or mismatched shares without reading them', () => {
	using _globals = shellGlobals()
	const where = '/recipes/import'
	window.__qmShareImport = {
		text: 'Soup\n1 onion',
		for: '/recipes',
		expiresAt: 10_000,
	}
	dropStaleShareImport(where, 5_000)
	expect('__qmShareImport' in window).toBe(false)

	window.__qmShareImport = {
		text: 'Soup\n1 onion',
		for: where,
		expiresAt: 4_999,
	}
	expect(takeShareImport(5, where, 5_000)).toBeNull()
	expect('__qmShareImport' in window).toBe(false)

	window.__qmShareImport = {
		text: 'Soup\n1 onion',
		for: where,
		expiresAt: 10_000,
	}
	discardShareImport()
	expect('__qmShareImport' in window).toBe(false)
})

// --- timers -----------------------------------------------------------------

test('scheduleShellTimer and cancelShellTimer do nothing when timer handler is absent (prev TestFlight compat)', () => {
	using _globals = shellGlobals()
	const hapticHandler = recordingHandler()
	installHandlers({ haptic: hapticHandler.handler })
	expect(() =>
		scheduleShellTimer({ id: 't1', title: 'Roast Chicken', seconds: 720 }),
	).not.toThrow()
	expect(() => cancelShellTimer('t1')).not.toThrow()
	expect(hapticHandler.messages).toEqual([])
})

test('scheduleShellTimer posts validated JSON string to the timer handler', () => {
	using _globals = shellGlobals()
	const timer = recordingHandler()
	installHandlers({ timer: timer.handler })
	scheduleShellTimer({
		id: 't1',
		title: '  Roast Chicken · 12 min  ',
		seconds: 720.4,
	})
	expect(timer.messages).toHaveLength(1)
	expect(JSON.parse(String(timer.messages[0]))).toEqual({
		action: 'schedule',
		id: 't1',
		title: 'Roast Chicken · 12 min',
		seconds: 720,
	})
})

test('scheduleShellTimer rejects invalid id, empty title, or out-of-range seconds', () => {
	using _globals = shellGlobals()
	const timer = recordingHandler()
	installHandlers({ timer: timer.handler })
	scheduleShellTimer({ id: '   ', title: 'Soup', seconds: 60 })
	scheduleShellTimer({ id: 'x'.repeat(129), title: 'Soup', seconds: 60 })
	scheduleShellTimer({ id: 't1', title: '   ', seconds: 60 })
	scheduleShellTimer({ id: 't1', title: 'Soup', seconds: 0 })
	scheduleShellTimer({ id: 't1', title: 'Soup', seconds: -10 })
	scheduleShellTimer({ id: 't1', title: 'Soup', seconds: 86_401 })
	scheduleShellTimer({ id: 't1', title: 'Soup', seconds: Number.NaN })
	expect(timer.messages).toEqual([])
})

test('scheduleShellTimer clamps title to 200 Unicode code points without splitting surrogates', () => {
	using _globals = shellGlobals()
	const timer = recordingHandler()
	installHandlers({ timer: timer.handler })
	scheduleShellTimer({ id: 't1', title: 'a'.repeat(250), seconds: 60 })
	const payload = JSON.parse(String(timer.messages[0])) as { title: string }
	expect(payload.title).toHaveLength(200)

	// Emoji at code point index 199 (UTF-16 index 199..200) must not be sliced in half.
	scheduleShellTimer({
		id: 't2',
		title: `${'a'.repeat(199)}🍲extra`,
		seconds: 60,
	})
	const emojiPayload = JSON.parse(String(timer.messages[1])) as {
		title: string
	}
	expect(emojiPayload.title).toBe(`${'a'.repeat(199)}🍲`)
	expect(Array.from(emojiPayload.title)).toHaveLength(200)
})

test('cancelShellTimer posts JSON string and ignores invalid ids', () => {
	using _globals = shellGlobals()
	const timer = recordingHandler()
	installHandlers({ timer: timer.handler })
	cancelShellTimer('')
	cancelShellTimer('  ')
	cancelShellTimer('x'.repeat(129))
	cancelShellTimer('t1')
	expect(timer.messages).toEqual([
		JSON.stringify({ action: 'cancel', id: 't1' }),
	])
})

test('timer bridge calls swallow postMessage errors', () => {
	using _globals = shellGlobals()
	installHandlers({
		timer: {
			postMessage: () => {
				throw new Error('bridge closed')
			},
		},
	})
	expect(() =>
		scheduleShellTimer({ id: 't1', title: 'Soup', seconds: 60 }),
	).not.toThrow()
	expect(() => cancelShellTimer('t1')).not.toThrow()
})

test('hasNativeSystemTimers requires both __qmShellCapabilities.systemTimers and timer handler', () => {
	using _globals = shellGlobals()
	expect(hasNativeSystemTimers()).toBe(false)

	// Previous TestFlight build: timer handler exists, no capabilities global.
	installHandlers({ timer: recordingHandler().handler })
	expect(hasNativeSystemTimers()).toBe(false)

	// iOS 17-25 shell: explicitly false.
	window.__qmShellCapabilities = { systemTimers: false }
	expect(hasNativeSystemTimers()).toBe(false)

	// Capabilities true but handler missing.
	delete window.webkit
	window.__qmShellCapabilities = { systemTimers: true }
	expect(hasNativeSystemTimers()).toBe(false)

	// Both present.
	installHandlers({ timer: recordingHandler().handler })
	expect(hasNativeSystemTimers()).toBe(true)
})

test('scheduleShellTimer returns whether the message was posted', () => {
	using _globals = shellGlobals()
	expect(scheduleShellTimer({ id: 't1', title: 'Soup', seconds: 60 })).toBe(
		false,
	)

	installHandlers({ timer: recordingHandler().handler })
	expect(scheduleShellTimer({ id: 't1', title: 'Soup', seconds: 0 })).toBe(
		false,
	)
	expect(scheduleShellTimer({ id: 't1', title: 'Soup', seconds: 60 })).toBe(
		true,
	)

	installHandlers({
		timer: {
			postMessage: () => {
				throw new Error('bridge closed')
			},
		},
	})
	expect(scheduleShellTimer({ id: 't1', title: 'Soup', seconds: 60 })).toBe(
		false,
	)
})

test('listenForShellTimerResult validates event payloads and unsubscribes cleanly', () => {
	using _globals = shellGlobals()
	const received: ShellTimerResult[] = []
	const unsubscribe = listenForShellTimerResult((result) => {
		received.push(result)
	})

	window.dispatchEvent(new CustomEvent(TIMER_RESULT_EVENT))
	window.dispatchEvent(
		new CustomEvent(TIMER_RESULT_EVENT, {
			detail: { id: '   ', status: 'scheduled' },
		}),
	)
	window.dispatchEvent(
		new CustomEvent(TIMER_RESULT_EVENT, {
			detail: { id: 't1', status: 'unknown' },
		}),
	)
	window.dispatchEvent(
		new CustomEvent(TIMER_RESULT_EVENT, {
			detail: { id: 't1', status: 'scheduled' },
		}),
	)
	window.dispatchEvent(
		new CustomEvent(TIMER_RESULT_EVENT, {
			detail: { id: 't2', status: 'denied' },
		}),
	)
	window.dispatchEvent(
		new CustomEvent(TIMER_RESULT_EVENT, {
			detail: { id: 't3', status: 'failed' },
		}),
	)

	unsubscribe()
	window.dispatchEvent(
		new CustomEvent(TIMER_RESULT_EVENT, {
			detail: { id: 't4', status: 'scheduled' },
		}),
	)

	expect(received).toEqual([
		{ id: 't1', status: 'scheduled' },
		{ id: 't2', status: 'denied' },
		{ id: 't3', status: 'failed' },
	])
})

test('hasNativeSystemTimerSync requires systemTimers, systemTimerSync, and timer handler', () => {
	using _globals = shellGlobals()
	expect(hasNativeSystemTimerSync()).toBe(false)

	// TestFlight 01ccf748: systemTimers true, systemTimerSync missing.
	installHandlers({ timer: recordingHandler().handler })
	window.__qmShellCapabilities = { systemTimers: true }
	expect(hasNativeSystemTimerSync()).toBe(false)

	// Explicitly false.
	window.__qmShellCapabilities = { systemTimers: true, systemTimerSync: false }
	expect(hasNativeSystemTimerSync()).toBe(false)

	// systemTimerSync true without systemTimers.
	window.__qmShellCapabilities = { systemTimers: false, systemTimerSync: true }
	expect(hasNativeSystemTimerSync()).toBe(false)

	// Capabilities true but handler missing.
	delete window.webkit
	window.__qmShellCapabilities = { systemTimers: true, systemTimerSync: true }
	expect(hasNativeSystemTimerSync()).toBe(false)

	// All present.
	installHandlers({ timer: recordingHandler().handler })
	expect(hasNativeSystemTimerSync()).toBe(true)
})

test('pauseShellTimer, resumeShellTimer, and stopShellTimer validate ids and swallow bridge errors', () => {
	using _globals = shellGlobals()
	const rec = recordingHandler()
	installHandlers({ timer: rec.handler })

	pauseShellTimer('   ')
	resumeShellTimer('a'.repeat(129))
	stopShellTimer('')
	expect(rec.messages).toEqual([])

	pauseShellTimer(' t1 ')
	resumeShellTimer('t2')
	stopShellTimer('t3')
	expect(rec.messages).toEqual([
		JSON.stringify({ action: 'pause', id: 't1' }),
		JSON.stringify({ action: 'resume', id: 't2' }),
		JSON.stringify({ action: 'stop', id: 't3' }),
	])

	installHandlers({
		timer: {
			postMessage: () => {
				throw new Error('bridge closed')
			},
		},
	})
	expect(() => pauseShellTimer('t1')).not.toThrow()
	expect(() => resumeShellTimer('t1')).not.toThrow()
	expect(() => stopShellTimer('t1')).not.toThrow()
})

test('readShellTimers and listenForShellTimerSync validate snapshots and unsubscribe cleanly', () => {
	using _globals = shellGlobals()
	expect(readShellTimers()).toBeNull()

	window.__qmShellTimers = 'not-an-array'
	expect(readShellTimers()).toBeNull()

	window.__qmShellTimers = []
	expect(readShellTimers()).toEqual([])

	window.__qmShellTimers = [
		null,
		{ id: '   ', state: 'running' },
		{ id: 'bad-state', state: 'scheduled' },
		{ id: 'a'.repeat(129), state: 'paused' },
		{
			id: 't1',
			state: 'running',
			title: 'Simmer',
			endsAt: 1_700_000_000_000,
			remainingSeconds: 120,
			durationSeconds: 600,
		},
		{
			id: 't2',
			state: 'paused',
			endsAt: Number.NaN,
			remainingSeconds: -1,
			durationSeconds: 0,
		},
		{
			id: 't3',
			state: 'alerting',
		},
	]
	expect(readShellTimers()).toEqual([
		{
			id: 't1',
			state: 'running',
			title: 'Simmer',
			endsAt: 1_700_000_000_000,
			remainingSeconds: 120,
			durationSeconds: 600,
		},
		{
			id: 't2',
			state: 'paused',
		},
		{
			id: 't3',
			state: 'alerting',
		},
	])

	const received: unknown[] = []
	const unsubscribe = listenForShellTimerSync((timers) => {
		received.push(timers)
	})

	window.dispatchEvent(new CustomEvent(TIMER_SYNC_EVENT))
	window.dispatchEvent(
		new CustomEvent(TIMER_SYNC_EVENT, { detail: { timers: 'bad' } }),
	)
	window.dispatchEvent(
		new CustomEvent(TIMER_SYNC_EVENT, { detail: { timers: [] } }),
	)
	window.dispatchEvent(
		new CustomEvent(TIMER_SYNC_EVENT, {
			detail: {
				timers: [
					{ id: 'bad', state: 'nope' },
					{ id: 'ok', state: 'alerting', title: 'Done' },
				],
			},
		}),
	)

	unsubscribe()
	window.dispatchEvent(
		new CustomEvent(TIMER_SYNC_EVENT, { detail: { timers: [] } }),
	)

	expect(received).toEqual([
		[],
		[{ id: 'ok', state: 'alerting', title: 'Done' }],
	])
})
