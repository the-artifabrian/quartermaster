/**
 * @vitest-environment jsdom
 */
import {
	act,
	fireEvent,
	render,
	renderHook,
	screen,
} from '@testing-library/react'
import { StrictMode, type ReactNode } from 'react'
import { MemoryRouter } from 'react-router'
import { describe, expect, test, vi } from 'vitest'
import {
	MAX_TIMERS,
	type RecipeTimer,
	saveTimers,
	startTimer,
	timerStorageKey,
} from '#app/utils/recipe-timers.ts'
import {
	TIMER_RESULT_EVENT,
	TIMER_SYNC_EVENT,
} from '#app/utils/shell-bridge.ts'
import {
	findExistingTimerForCue,
	formatTimerLabel,
	RecipeTimerTray,
	selectFeaturedTimer,
	useRecipeTimers,
} from './recipe-timer-tray.tsx'

function setupEnv({
	systemTimers,
	systemTimerSync,
}: { systemTimers?: boolean; systemTimerSync?: boolean } = {}) {
	localStorage.clear()
	const timerMessages: string[] = []
	const hapticMessages: string[] = []
	window.webkit = {
		messageHandlers: {
			timer: { postMessage: (msg: string) => timerMessages.push(msg) },
			haptic: { postMessage: (msg: string) => hapticMessages.push(msg) },
		},
	}
	if (systemTimers !== undefined || systemTimerSync !== undefined) {
		window.__qmShellCapabilities = {
			...(systemTimers !== undefined ? { systemTimers } : {}),
			...(systemTimerSync !== undefined ? { systemTimerSync } : {}),
		}
	}
	return {
		timerMessages,
		hapticMessages,
		[Symbol.dispose]() {
			vi.useRealTimers()
			vi.unstubAllGlobals()
			localStorage.clear()
			delete window.webkit
			delete window.__qmShellCapabilities
			delete window.__qmShellTimers
		},
	}
}

const strictWrapper = ({ children }: { children: ReactNode }) => (
	<StrictMode>{children}</StrictMode>
)

describe('useRecipeTimers', () => {
	test('initial mount and user/household switch never wipe or leak timers across scopes', () => {
		using _env = setupEnv()
		const now = Date.now()
		const h1Timers = startTimer(
			[],
			{
				id: 'h1-t1',
				recipeId: 'r1',
				recipeTitle: 'Soup',
				label: 'Soup · 10 min',
				durationSeconds: 600,
			},
			now,
		).timers
		saveTimers('u1', 'h1', h1Timers)

		const { result, rerender } = renderHook(
			({ userId, householdId }) => useRecipeTimers({ userId, householdId }),
			{ initialProps: { userId: 'u1', householdId: 'h1' } },
		)

		// Restores h1 timer without wiping localStorage on mount.
		expect(result.current.timers.map((t) => t.id)).toEqual(['h1-t1'])
		expect(localStorage.getItem(timerStorageKey('u1', 'h1'))).not.toBeNull()

		// Switching household to h2 must NOT leak h1 timers into h2's storage key.
		rerender({ userId: 'u1', householdId: 'h2' })
		expect(result.current.timers).toEqual([])
		expect(localStorage.getItem(timerStorageKey('u1', 'h2'))).toBeNull()
		expect(localStorage.getItem(timerStorageKey('u1', 'h1'))).not.toBeNull()
	})

	test('StrictMode does not duplicate shell schedule, haptic, or done notifications', () => {
		using env = setupEnv()
		vi.useFakeTimers({ now: 100_000 })
		const notifySpy = vi.fn()
		class FakeNotification {
			static permission = 'granted'
			constructor(title: string, options?: NotificationOptions) {
				notifySpy(title, options)
			}
		}
		vi.stubGlobal('Notification', FakeNotification)

		const { result } = renderHook(
			() => useRecipeTimers({ userId: 'u1', householdId: 'h1' }),
			{ wrapper: strictWrapper },
		)

		act(() => {
			result.current.start({
				recipeId: 'r1',
				recipeTitle: 'Tea',
				label: 'Tea · 1 sec',
				durationSeconds: 1,
			})
		})
		expect(env.timerMessages).toHaveLength(1)
		expect(env.hapticMessages).toEqual(['selection'])

		act(() => {
			vi.advanceTimersByTime(1_100)
		})
		expect(result.current.timers[0]!.status).toBe('done')
		expect(notifySpy).toHaveBeenCalledTimes(1)
		expect(env.hapticMessages).toEqual(['selection', 'success'])
	})

	test('cancels shell notification for timer evicted past MAX_TIMERS', () => {
		using env = setupEnv()
		const { result } = renderHook(() =>
			useRecipeTimers({ userId: 'u1', householdId: 'h1' }),
		)

		for (let i = 1; i <= MAX_TIMERS; i++) {
			act(() => {
				result.current.start({
					recipeId: 'r1',
					recipeTitle: 'Dish',
					label: `Step ${i}`,
					durationSeconds: 600,
				})
			})
		}
		const oldestId = result.current.timers[0]!.id
		env.timerMessages.length = 0

		act(() => {
			result.current.start({
				recipeId: 'r1',
				recipeTitle: 'Dish',
				label: 'Step 9',
				durationSeconds: 600,
			})
		})

		const parsed = env.timerMessages.map(
			(m) => JSON.parse(m) as { action: string; id: string },
		)
		expect(parsed).toContainEqual({ action: 'cancel', id: oldestId })
		expect(parsed.filter((p) => p.action === 'schedule')).toHaveLength(1)
	})

	test('syncs timers from cross-tab storage event without re-announcing', () => {
		using env = setupEnv()
		const notifySpy = vi.fn()
		class FakeNotification {
			static permission = 'granted'
			constructor(title: string) {
				notifySpy(title)
			}
		}
		vi.stubGlobal('Notification', FakeNotification)

		const { result } = renderHook(() =>
			useRecipeTimers({ userId: 'u1', householdId: 'h1' }),
		)
		const otherTabTimers = startTimer(
			[],
			{
				id: 'other-tab-1',
				recipeId: 'r1',
				recipeTitle: 'Bread',
				label: 'Bread · 5 min',
				durationSeconds: 300,
			},
			Date.now(),
		).timers
		saveTimers('u1', 'h1', otherTabTimers)

		act(() => {
			window.dispatchEvent(
				new StorageEvent('storage', { key: timerStorageKey('u1', 'h1') }),
			)
		})
		expect(result.current.timers.map((t) => t.id)).toEqual(['other-tab-1'])
		expect(notifySpy).not.toHaveBeenCalled()
		expect(env.hapticMessages).toEqual([])
	})

	test('announces unnotified expired timer once on mount and reschedules shell notification on +1m from Done', () => {
		using env = setupEnv()
		vi.useFakeTimers({ now: 200_000 })
		const notifySpy = vi.fn()
		class FakeNotification {
			static permission = 'granted'
			constructor(title: string, options?: NotificationOptions) {
				notifySpy(title, options)
			}
		}
		vi.stubGlobal('Notification', FakeNotification)

		const expired = startTimer(
			[],
			{
				id: 'expired-on-mount',
				recipeId: 'r1',
				recipeTitle: 'Eggs',
				label: 'Eggs · 1 min',
				durationSeconds: 60,
			},
			100_000,
		).timers
		saveTimers('u1', 'h1', expired)

		const { result } = renderHook(
			() => useRecipeTimers({ userId: 'u1', householdId: 'h1' }),
			{ wrapper: strictWrapper },
		)

		expect(result.current.timers[0]!.status).toBe('done')
		expect(result.current.timers[0]!.notified).toBe(true)
		expect(notifySpy).toHaveBeenCalledTimes(1)
		expect(env.hapticMessages).toEqual(['success'])

		env.timerMessages.length = 0
		act(() => {
			result.current.extendMinute('expired-on-mount')
		})
		expect(result.current.timers[0]!.status).toBe('running')
		expect(result.current.timers[0]!.notified).toBe(false)
		expect(env.timerMessages).toEqual([
			JSON.stringify({
				action: 'schedule',
				id: 'expired-on-mount',
				title: 'Eggs · 1 min',
				seconds: 60,
			}),
		])
	})

	test('native system timer scheduled tracks nativeBacked timer in tray, skips web chime/notification, and sends pause/resume/+1m/stop/cancel', () => {
		using env = setupEnv({ systemTimers: true, systemTimerSync: true })
		vi.useFakeTimers({ now: 100_000 })
		const notifySpy = vi.fn()
		class FakeNotification {
			static permission = 'granted'
			constructor(title: string) {
				notifySpy(title)
			}
		}
		vi.stubGlobal('Notification', FakeNotification)

		const { result } = renderHook(
			() => useRecipeTimers({ userId: 'u1', householdId: 'h1' }),
			{ wrapper: strictWrapper },
		)

		act(() => {
			result.current.start({
				recipeId: 'r1',
				recipeTitle: 'Herb Roast',
				label: 'Herb Roast · Step 1 (12 min)',
				durationLabel: '12 min',
				durationSeconds: 720,
			})
		})

		expect(result.current.timers).toEqual([])
		expect(env.timerMessages).toHaveLength(1)
		const sent = JSON.parse(env.timerMessages[0]!) as {
			action: string
			id: string
			title: string
			seconds: number
		}
		expect(sent).toMatchObject({
			action: 'schedule',
			title: 'Herb Roast · Step 1 (12 min)',
			seconds: 720,
		})

		// Unknown id is ignored.
		act(() => {
			window.dispatchEvent(
				new CustomEvent(TIMER_RESULT_EVENT, {
					detail: { id: 'unknown-id', status: 'scheduled' },
				}),
			)
		})
		expect(result.current.timers).toEqual([])

		// Matching result tracks timer as nativeBacked once even if duplicated.
		act(() => {
			window.dispatchEvent(
				new CustomEvent(TIMER_RESULT_EVENT, {
					detail: { id: sent.id, status: 'scheduled' },
				}),
			)
			window.dispatchEvent(
				new CustomEvent(TIMER_RESULT_EVENT, {
					detail: { id: sent.id, status: 'scheduled' },
				}),
			)
		})
		expect(result.current.timers).toHaveLength(1)
		expect(result.current.timers[0]).toMatchObject({
			id: sent.id,
			nativeBacked: true,
			status: 'running',
			label: 'Herb Roast · Step 1 (12 min)',
		})
		expect(env.hapticMessages).toEqual(['success'])

		env.timerMessages.length = 0
		act(() => {
			result.current.pause(sent.id)
			result.current.resume(sent.id)
			result.current.extendMinute(sent.id)
		})
		expect(env.timerMessages.map((m) => JSON.parse(m))).toEqual([
			{ action: 'pause', id: sent.id },
			{ action: 'resume', id: sent.id },
			{
				action: 'schedule',
				id: sent.id,
				title: 'Herb Roast · Step 1 (12 min)',
				seconds: 780,
			},
		])

		// Reschedule result must NOT duplicate the timer or replay success haptic.
		const hapticsBeforeReschedResult = env.hapticMessages.length
		act(() => {
			window.dispatchEvent(
				new CustomEvent(TIMER_RESULT_EVENT, {
					detail: { id: sent.id, status: 'scheduled' },
				}),
			)
		})
		expect(result.current.timers).toHaveLength(1)
		expect(env.hapticMessages).toHaveLength(hapticsBeforeReschedResult)

		// Advance past endsAt: nativeBacked timer transitions to done WITHOUT web Notification.
		act(() => {
			vi.advanceTimersByTime(781_000)
		})
		expect(result.current.timers[0]!.status).toBe('done')
		expect(notifySpy).not.toHaveBeenCalled()

		// Dismissing a done nativeBacked timer sends `stop`.
		env.timerMessages.length = 0
		act(() => {
			result.current.dismissDone(sent.id)
		})
		expect(result.current.timers).toEqual([])
		expect(env.timerMessages).toEqual([
			JSON.stringify({ action: 'stop', id: sent.id }),
		])
	})

	test('qm:timer-sync reconciles external pause, resume, alerting, cancel, orphan reconstruction, and protects pending schedules', () => {
		using env = setupEnv({ systemTimers: true, systemTimerSync: true })
		vi.useFakeTimers({ now: 100_000 })
		const { result } = renderHook(() =>
			useRecipeTimers({ userId: 'u1', householdId: 'h1' }),
		)

		// Start a pending native timer (not yet confirmed) and add one active native timer.
		act(() => {
			result.current.start({
				recipeId: 'r1',
				recipeTitle: 'Soup',
				label: 'Soup · 10 min',
				durationSeconds: 600,
			})
		})
		const pendingId = (JSON.parse(env.timerMessages[0]!) as { id: string }).id
		act(() => {
			window.dispatchEvent(
				new CustomEvent(TIMER_RESULT_EVENT, {
					detail: { id: pendingId, status: 'scheduled' },
				}),
			)
		})
		// Kick off an in-flight +1m reschedule on pendingId.
		act(() => {
			result.current.extendMinute(pendingId)
		})

		// Sync arrives with stale endsAt for pendingId, plus an unknown Lock Screen timer.
		act(() => {
			window.dispatchEvent(
				new CustomEvent(TIMER_SYNC_EVENT, {
					detail: {
						timers: [
							{
								id: pendingId,
								state: 'running',
								endsAt: 100_000 + 600_000,
							},
							{
								id: 'orphan-native',
								state: 'paused',
								title: 'Bread dough',
								remainingSeconds: 90,
							},
						],
					},
				}),
			)
		})
		// Pending reschedule stays at +660s (not rolled back to +600s); orphan appears.
		expect(result.current.timers).toHaveLength(2)
		expect(result.current.timers.find((t) => t.id === pendingId)?.endsAt).toBe(
			100_000 + 660_000,
		)
		expect(
			result.current.timers.find((t) => t.id === 'orphan-native'),
		).toMatchObject({
			nativeBacked: true,
			label: 'Bread dough',
			status: 'paused',
			remainingSeconds: 90,
		})

		// Settle the reschedule, then sync alerting + removal.
		act(() => {
			window.dispatchEvent(
				new CustomEvent(TIMER_RESULT_EVENT, {
					detail: { id: pendingId, status: 'scheduled' },
				}),
			)
			window.dispatchEvent(
				new CustomEvent(TIMER_SYNC_EVENT, {
					detail: {
						timers: [{ id: 'orphan-native', state: 'alerting' }],
					},
				}),
			)
		})
		expect(result.current.timers).toHaveLength(1)
		expect(result.current.timers[0]).toMatchObject({
			id: 'orphan-native',
			status: 'done',
			notified: true,
		})
	})

	test('TestFlight 01ccf748 backward compat (systemTimers without systemTimerSync) tracks timer and maps pause/resume/cancel/stop to cancel/schedule', () => {
		using env = setupEnv({ systemTimers: true })
		vi.useFakeTimers({ now: 100_000 })
		const { result } = renderHook(() =>
			useRecipeTimers({ userId: 'u1', householdId: 'h1' }),
		)

		act(() => {
			result.current.start({
				recipeId: 'r1',
				recipeTitle: 'Stew',
				label: 'Stew · 5 min',
				durationSeconds: 300,
			})
		})
		const sent = JSON.parse(env.timerMessages[0]!) as { id: string }
		act(() => {
			window.dispatchEvent(
				new CustomEvent(TIMER_RESULT_EVENT, {
					detail: { id: sent.id, status: 'scheduled' },
				}),
			)
		})
		expect(result.current.timers).toHaveLength(1)
		expect(result.current.timers[0]!.nativeBacked).toBe(true)

		env.timerMessages.length = 0
		act(() => {
			result.current.pause(sent.id)
			result.current.resume(sent.id)
			result.current.cancel(sent.id)
		})
		expect(env.timerMessages.map((m) => JSON.parse(m))).toEqual([
			{ action: 'cancel', id: sent.id },
			{ action: 'schedule', id: sent.id, title: 'Stew · 5 min', seconds: 300 },
			{ action: 'cancel', id: sent.id },
		])
	})

	test('reschedule failure clears nativeBacked so Web alert still fires', () => {
		using env = setupEnv({ systemTimers: true, systemTimerSync: true })
		vi.useFakeTimers({ now: 100_000 })
		const notifySpy = vi.fn()
		class FakeNotification {
			static permission = 'granted'
			constructor(title: string) {
				notifySpy(title)
			}
		}
		vi.stubGlobal('Notification', FakeNotification)

		const { result } = renderHook(() =>
			useRecipeTimers({ userId: 'u1', householdId: 'h1' }),
		)

		act(() => {
			result.current.start({
				recipeId: 'r1',
				recipeTitle: 'Glaze',
				label: 'Glaze · 1 min',
				durationSeconds: 60,
			})
		})
		const sent = JSON.parse(env.timerMessages[0]!) as { id: string }
		act(() => {
			window.dispatchEvent(
				new CustomEvent(TIMER_RESULT_EVENT, {
					detail: { id: sent.id, status: 'scheduled' },
				}),
			)
		})
		expect(result.current.timers[0]!.nativeBacked).toBe(true)

		act(() => {
			result.current.extendMinute(sent.id)
		})
		act(() => {
			window.dispatchEvent(
				new CustomEvent(TIMER_RESULT_EVENT, {
					detail: { id: sent.id, status: 'failed' },
				}),
			)
		})
		expect(result.current.timers[0]!.nativeBacked).toBeUndefined()

		act(() => {
			vi.advanceTimersByTime(121_000)
		})
		expect(result.current.timers[0]!.status).toBe('done')
		expect(notifySpy).toHaveBeenCalledTimes(1)
	})

	test.each(['denied', 'failed'] as const)(
		'native system timer %s falls back to web tray without re-posting schedule',
		(status) => {
			using env = setupEnv({ systemTimers: true, systemTimerSync: true })
			const { result } = renderHook(() =>
				useRecipeTimers({ userId: 'u1', householdId: 'h1' }),
			)

			act(() => {
				result.current.start({
					recipeId: 'r1',
					recipeTitle: 'Pasta',
					label: 'Pasta · Step 1 (8 min)',
					durationLabel: '8 min',
					durationSeconds: 480,
				})
			})
			expect(env.timerMessages).toHaveLength(1)
			const sent = JSON.parse(env.timerMessages[0]!) as { id: string }

			act(() => {
				window.dispatchEvent(
					new CustomEvent(TIMER_RESULT_EVENT, {
						detail: { id: sent.id, status },
					}),
				)
			})
			expect(result.current.timers).toHaveLength(1)
			expect(result.current.timers[0]).toMatchObject({
				id: sent.id,
				label: 'Pasta · Step 1 (8 min)',
				durationSeconds: 480,
				status: 'running',
			})
			expect(result.current.timers[0]!.nativeBacked).toBeUndefined()
			// Must NOT re-post scheduleShellTimer on fallback, pause, resume, +1m, or cancel.
			expect(env.timerMessages).toHaveLength(1)
			expect(env.hapticMessages).toEqual(['selection'])

			act(() => {
				result.current.pause(sent.id)
				result.current.extendMinute(sent.id)
				result.current.resume(sent.id)
				result.current.cancel(sent.id)
			})
			expect(env.timerMessages).toHaveLength(1)
		},
	)

	test('switching user/household clears pending native timer results so they cannot leak across scopes', () => {
		using env = setupEnv({ systemTimers: true, systemTimerSync: true })
		const { result, rerender } = renderHook(
			({ userId, householdId }) => useRecipeTimers({ userId, householdId }),
			{ initialProps: { userId: 'u1', householdId: 'h1' } },
		)

		act(() => {
			result.current.start({
				recipeId: 'r1',
				recipeTitle: 'Chili',
				label: 'Chili · 20 min',
				durationSeconds: 1200,
			})
		})
		const sent = JSON.parse(env.timerMessages[0]!) as { id: string }

		rerender({ userId: 'u1', householdId: 'h2' })

		act(() => {
			window.dispatchEvent(
				new CustomEvent(TIMER_RESULT_EVENT, {
					detail: { id: sent.id, status: 'denied' },
				}),
			)
		})
		expect(result.current.timers).toEqual([])
		expect(localStorage.getItem(timerStorageKey('u1', 'h2'))).toBeNull()
	})

	test('previous TestFlight build (timer handler without __qmShellCapabilities) keeps web tray and posts schedule', () => {
		using env = setupEnv()
		const { result } = renderHook(() =>
			useRecipeTimers({ userId: 'u1', householdId: 'h1' }),
		)

		act(() => {
			result.current.start({
				recipeId: 'r1',
				recipeTitle: 'Soup',
				label: 'Soup · 10 min',
				durationSeconds: 600,
			})
		})
		expect(result.current.timers).toHaveLength(1)
		expect(env.timerMessages).toHaveLength(1)
	})
})

function makeTimer(overrides: Partial<RecipeTimer> = {}): RecipeTimer {
	return {
		id: 't1',
		recipeId: 'r1',
		recipeTitle: 'Herb Roast',
		label: 'Step 4 · 12 min',
		durationSeconds: 720,
		status: 'running',
		endsAt: 100_000 + 720_000,
		remainingSeconds: 720,
		createdAt: 100_000,
		...overrides,
	}
}

describe('formatTimerLabel', () => {
	test('formats new Step N · dur primary and hides Recipe title on its own page', () => {
		expect(
			formatTimerLabel(
				{ recipeId: 'r1', recipeTitle: 'Herb Roast', label: 'Step 4 · 12 min' },
				'/recipes/r1',
			),
		).toEqual({
			primary: 'Step 4 · 12 min',
			short: 'Step 4',
			secondary: null,
		})
		expect(
			formatTimerLabel(
				{ recipeId: 'r1', recipeTitle: 'Herb Roast', label: 'Step 4 · 12 min' },
				'/recipes/r1/',
			).secondary,
		).toBeNull()
	})

	test('shows Recipe title secondary when off that Recipe page, avoiding prefix collisions', () => {
		expect(
			formatTimerLabel(
				{ recipeId: 'r1', recipeTitle: 'Herb Roast', label: 'Step 4 · 12 min' },
				'/shopping',
			),
		).toEqual({
			primary: 'Step 4 · 12 min',
			short: 'Step 4',
			secondary: 'Herb Roast',
		})
		expect(
			formatTimerLabel(
				{ recipeId: 'r1', recipeTitle: 'Herb Roast', label: 'Step 4 · 12 min' },
				'/recipes/r10',
			).secondary,
		).toBe('Herb Roast')
	})

	test('normalizes legacy persisted "Title · Step N (dur)" format', () => {
		expect(
			formatTimerLabel(
				{
					recipeId: 'r1',
					recipeTitle: 'Herb Roast',
					label: 'Herb Roast · Step 1 (12 min)',
				},
				'/recipes/r1',
			),
		).toEqual({
			primary: 'Step 1 · 12 min',
			short: 'Step 1',
			secondary: null,
		})
		expect(
			formatTimerLabel(
				{
					recipeId: 'r1',
					recipeTitle: 'Herb Roast',
					label: 'Herb Roast · Step 1 (12 min)',
				},
				'/plan',
			),
		).toEqual({
			primary: 'Step 1 · 12 min',
			short: 'Step 1',
			secondary: 'Herb Roast',
		})
	})

	test('keeps freeform AlarmKit timer labels intact and parses reconstructed prefixed Step labels', () => {
		expect(
			formatTimerLabel(
				{ recipeId: '', recipeTitle: '', label: 'Bread dough' },
				'/shopping',
			),
		).toEqual({
			primary: 'Bread dough',
			short: 'Bread dough',
			secondary: null,
		})
		expect(
			formatTimerLabel(
				{
					recipeId: '',
					recipeTitle: '',
					label: 'Lemon Orzo · Step 1 · 12 min',
				},
				'/shopping',
			),
		).toEqual({
			primary: 'Step 1 · 12 min',
			short: 'Step 1',
			secondary: 'Lemon Orzo',
		})
	})
})

describe('findExistingTimerForCue', () => {
	test('matches running or paused timer for same recipe, step, and duration cue even after +1m', () => {
		const running = makeTimer({ id: 'run-1', durationSeconds: 780 })
		const paused = makeTimer({
			id: 'pause-1',
			status: 'paused',
			endsAt: null,
			label: 'Step 2 · 5 min',
			durationSeconds: 300,
		})
		const legacy = makeTimer({
			id: 'legacy-1',
			recipeId: 'r2',
			label: 'Soup · Step 3 (8 min)',
			durationSeconds: 480,
		})
		const timers = [running, paused, legacy]

		expect(
			findExistingTimerForCue(timers, {
				recipeId: 'r1',
				stepNumber: 4,
				durationLabel: '12 min',
				durationSeconds: 720,
			}),
		).toBe(running)
		expect(
			findExistingTimerForCue(timers, {
				recipeId: 'r1',
				stepNumber: 2,
				durationLabel: '5 min',
				durationSeconds: 300,
			}),
		).toBe(paused)
		expect(
			findExistingTimerForCue(timers, {
				recipeId: 'r2',
				stepNumber: 3,
				durationLabel: '8 min',
				durationSeconds: 480,
			}),
		).toBe(legacy)
	})

	test('does not match different cue on same step, different step, different recipe, or done timer', () => {
		const timers = [
			makeTimer({ id: 't1', label: 'Step 4 · 12 min', durationSeconds: 720 }),
			makeTimer({
				id: 't-done',
				label: 'Step 5 · 10 min',
				durationSeconds: 600,
				status: 'done',
				endsAt: null,
				remainingSeconds: 0,
			}),
		]
		expect(
			findExistingTimerForCue(timers, {
				recipeId: 'r1',
				stepNumber: 4,
				durationLabel: '20 min',
				durationSeconds: 1200,
			}),
		).toBeUndefined()
		expect(
			findExistingTimerForCue(timers, {
				recipeId: 'r1',
				stepNumber: 2,
				durationLabel: '12 min',
				durationSeconds: 720,
			}),
		).toBeUndefined()
		expect(
			findExistingTimerForCue(timers, {
				recipeId: 'r99',
				stepNumber: 4,
				durationLabel: '12 min',
				durationSeconds: 720,
			}),
		).toBeUndefined()
		expect(
			findExistingTimerForCue(timers, {
				recipeId: 'r1',
				stepNumber: 5,
				durationLabel: '10 min',
				durationSeconds: 600,
			}),
		).toBeUndefined()
	})

	test('extending a 12 min timer with +1m never collides with a 13 min cue on the same step', () => {
		const extendedTwelve = makeTimer({
			id: 't-ext',
			label: 'Step 4 · 12 min',
			durationSeconds: 780, // +1m added to 12 min
		})
		expect(
			findExistingTimerForCue([extendedTwelve], {
				recipeId: 'r1',
				stepNumber: 4,
				durationLabel: '13 min',
				durationSeconds: 780,
			}),
		).toBeUndefined()
		expect(
			findExistingTimerForCue([extendedTwelve], {
				recipeId: 'r1',
				stepNumber: 4,
				durationLabel: '12 min',
				durationSeconds: 720,
			}),
		).toBe(extendedTwelve)
	})
})

describe('hasPendingCue / AlarmKit double-tap dedupe', () => {
	test('ignores duplicate schedule calls while an identical native cue is in flight', () => {
		using env = setupEnv({ systemTimers: true, systemTimerSync: true })
		const { result } = renderHook(() =>
			useRecipeTimers({ userId: 'u1', householdId: 'h1' }),
		)

		act(() => {
			result.current.start({
				recipeId: 'r1',
				recipeTitle: 'Lemon Orzo',
				label: 'Step 1 · 12 min',
				durationLabel: '12 min',
				durationSeconds: 720,
			})
			result.current.start({
				recipeId: 'r1',
				recipeTitle: 'Lemon Orzo',
				label: 'Step 1 · 12 min',
				durationLabel: '12 min',
				durationSeconds: 720,
			})
		})

		expect(env.timerMessages).toHaveLength(1)
		expect(
			result.current.hasPendingCue({
				recipeId: 'r1',
				stepNumber: 1,
				durationLabel: '12 min',
			}),
		).toBe(true)
		expect(
			result.current.hasPendingCue({
				recipeId: 'r1',
				stepNumber: 1,
				durationLabel: '5 min',
			}),
		).toBe(false)

		const sent = JSON.parse(env.timerMessages[0]!) as { id: string }
		act(() => {
			window.dispatchEvent(
				new CustomEvent(TIMER_RESULT_EVENT, {
					detail: { id: sent.id, status: 'scheduled' },
				}),
			)
		})
		expect(
			result.current.hasPendingCue({
				recipeId: 'r1',
				stepNumber: 1,
				durationLabel: '12 min',
			}),
		).toBe(false)
	})
})

describe('selectFeaturedTimer', () => {
	test('prefers done, then shortest running, then shortest paused', () => {
		const now = 100_000
		expect(selectFeaturedTimer([], now)).toBeNull()

		const pausedLong = makeTimer({
			id: 'p-long',
			status: 'paused',
			endsAt: null,
			remainingSeconds: 300,
		})
		const pausedShort = makeTimer({
			id: 'p-short',
			status: 'paused',
			endsAt: null,
			remainingSeconds: 60,
		})
		expect(selectFeaturedTimer([pausedLong, pausedShort], now)).toBe(
			pausedShort,
		)

		const runLong = makeTimer({
			id: 'r-long',
			endsAt: now + 600_000,
			remainingSeconds: 600,
		})
		const runShort = makeTimer({
			id: 'r-short',
			endsAt: now + 120_000,
			remainingSeconds: 120,
		})
		expect(selectFeaturedTimer([pausedShort, runLong, runShort], now)).toBe(
			runShort,
		)

		const done = makeTimer({
			id: 'done-1',
			status: 'done',
			endsAt: null,
			remainingSeconds: 0,
		})
		expect(selectFeaturedTimer([runShort, done], now)).toBe(done)
	})
})

describe('RecipeTimerTray UI', () => {
	test('collapses single running timer into compact pill with inline Pause/+1m and Recipe title off-Recipe, expanding on tap with Stop and Meal link', () => {
		const timer = makeTimer({
			id: 't1',
			recipeId: 'r1',
			recipeTitle: 'Herb Roast',
			label: 'Step 4 · 12 min',
			endsAt: 100_000 + 720_000,
			mealId: 'm1',
			mealItemId: 'mi1',
		})
		const onPause = vi.fn()
		const onCancel = vi.fn()
		const onAddMinute = vi.fn()
		render(
			<MemoryRouter initialEntries={['/shopping']}>
				<RecipeTimerTray
					timers={[timer]}
					now={100_000}
					onPause={onPause}
					onResume={vi.fn()}
					onAddMinute={onAddMinute}
					onCancel={onCancel}
					onDismissDone={vi.fn()}
				/>
			</MemoryRouter>,
		)

		const pill = screen.getByTestId('recipe-timer-summary')
		expect(pill).toHaveTextContent('12:00')
		expect(pill).toHaveTextContent('Step 4')
		// Truncated Recipe title shows off-Recipe on collapsed pill
		expect(screen.getByTestId('recipe-timer-summary-recipe')).toHaveTextContent(
			'Herb Roast',
		)
		// Inline quick actions on collapsed single-timer pill: Pause + +1m (Stop lives inside expanded tray)
		expect(screen.getByRole('button', { name: /Pause/ })).toBeVisible()
		expect(screen.getByRole('button', { name: /Add 1 minute/ })).toBeVisible()
		expect(screen.queryByRole('button', { name: /Stop/ })).toBeNull()

		fireEvent.click(pill)
		expect(screen.getByTestId('recipe-timer-pill')).toBeVisible()
		expect(screen.getByRole('button', { name: /Stop/ })).toBeVisible()
		expect(screen.getByRole('link', { name: 'Herb Roast' })).toHaveAttribute(
			'href',
			'/recipes/r1?mealId=m1&mealItemId=mi1',
		)
	})

	test('raises ringing timer tray above bottom sheets (data-has-done + z-70)', () => {
		const done = makeTimer({
			id: 't-done',
			status: 'done',
			endsAt: null,
			remainingSeconds: 0,
		})
		render(
			<MemoryRouter initialEntries={['/recipes/r1']}>
				<RecipeTimerTray
					timers={[done]}
					now={100_000}
					onPause={vi.fn()}
					onResume={vi.fn()}
					onAddMinute={vi.fn()}
					onCancel={vi.fn()}
					onDismissDone={vi.fn()}
				/>
			</MemoryRouter>,
		)
		const tray = screen.getByTestId('recipe-timer-tray')
		expect(tray).toHaveAttribute('data-has-done', 'true')
		expect(tray.className).toContain('z-70')
	})

	test('restore brings back a stopped running timer with its remaining wall-clock time', () => {
		using _env = setupEnv()
		vi.useFakeTimers({ now: 100_000 })
		const { result } = renderHook(() =>
			useRecipeTimers({ userId: 'u1', householdId: 'h1' }),
		)

		act(() => {
			result.current.start({
				recipeId: 'r1',
				recipeTitle: 'Herb Roast',
				label: 'Step 1 · 10 min',
				durationSeconds: 600,
				mealId: 'm1',
				mealItemId: 'mi1',
			})
		})
		const started = result.current.timers[0]!
		expect(started.mealId).toBe('m1')
		expect(started.mealItemId).toBe('mi1')

		let removed: RecipeTimer | null = null
		act(() => {
			removed = result.current.cancel(started.id)
		})
		expect(result.current.timers).toEqual([])
		expect(removed).not.toBeNull()

		act(() => {
			vi.advanceTimersByTime(2_000)
			result.current.restore(removed!)
		})
		expect(result.current.timers).toHaveLength(1)
		expect(result.current.timers[0]!).toMatchObject({
			id: started.id,
			status: 'running',
			endsAt: started.endsAt,
			remainingSeconds: 598,
			mealId: 'm1',
			mealItemId: 'mi1',
		})
	})

	test('restore strips nativeBacked on paused AlarmKit timer and announces expired nativeBacked timer locally', () => {
		using env = setupEnv({ systemTimers: true, systemTimerSync: true })
		vi.useFakeTimers({ now: 100_000 })
		const notifySpy = vi.fn()
		class FakeNotification {
			static permission = 'granted'
			constructor(title: string) {
				notifySpy(title)
			}
		}
		vi.stubGlobal('Notification', FakeNotification)

		const { result } = renderHook(() =>
			useRecipeTimers({ userId: 'u1', householdId: 'h1' }),
		)

		// Direct restore of a paused nativeBacked timer drops nativeBacked so
		// qm:timer-sync cannot silently delete it.
		const pausedNative = makeTimer({
			id: 'paused-native',
			status: 'paused',
			endsAt: null,
			remainingSeconds: 120,
			nativeBacked: true,
		})
		act(() => {
			result.current.restore(pausedNative)
		})
		expect(result.current.timers[0]).toMatchObject({
			id: 'paused-native',
			status: 'paused',
			remainingSeconds: 120,
		})
		expect(result.current.timers[0]!.nativeBacked).toBeUndefined()
		expect(env.timerMessages).toHaveLength(0)

		// Restoring an already-expired nativeBacked timer strips nativeBacked,
		// transitions to done, and alerts locally once.
		const expiredNative = makeTimer({
			id: 'expired-native',
			status: 'running',
			endsAt: 99_000,
			remainingSeconds: 1,
			nativeBacked: true,
		})
		act(() => {
			result.current.restore(expiredNative)
		})
		const restoredExpired = result.current.timers.find(
			(t) => t.id === 'expired-native',
		)
		expect(restoredExpired).toMatchObject({
			status: 'done',
			endsAt: null,
			remainingSeconds: 0,
			notified: true,
		})
		expect(restoredExpired?.nativeBacked).toBeUndefined()
		expect(notifySpy).toHaveBeenCalledTimes(1)
	})

	test('collapses multiple timers with +N badge and auto-expands with consistent Stop on done (Web & native)', () => {
		const t1 = makeTimer({
			id: 't1',
			label: 'Step 1 · 5 min',
			endsAt: 100_000 + 300_000,
		})
		const t2 = makeTimer({
			id: 't2',
			label: 'Step 4 · 12 min',
			endsAt: 100_000 + 720_000,
		})
		const onDismissDone = vi.fn()
		const { rerender } = render(
			<MemoryRouter initialEntries={['/recipes/r1']}>
				<RecipeTimerTray
					timers={[t1, t2]}
					now={100_000}
					onPause={vi.fn()}
					onResume={vi.fn()}
					onAddMinute={vi.fn()}
					onCancel={vi.fn()}
					onDismissDone={onDismissDone}
				/>
			</MemoryRouter>,
		)

		const countBadge = screen.getByTestId('recipe-timer-count-badge')
		expect(countBadge).toHaveTextContent('+1')
		expect(countBadge.className).not.toContain('bg-primary-tint')
		expect(countBadge.className).toContain('tabular-nums')
		expect(screen.queryByTestId('recipe-timer-pill')).toBeNull()

		// Web done timer auto-expands and shows Stop (not Dismiss icon)
		const t1Done: RecipeTimer = {
			...t1,
			status: 'done',
			endsAt: null,
			remainingSeconds: 0,
		}
		rerender(
			<MemoryRouter initialEntries={['/recipes/r1']}>
				<RecipeTimerTray
					timers={[t1Done, t2]}
					now={400_000}
					onPause={vi.fn()}
					onResume={vi.fn()}
					onAddMinute={vi.fn()}
					onCancel={vi.fn()}
					onDismissDone={onDismissDone}
				/>
			</MemoryRouter>,
		)

		expect(screen.getAllByTestId('recipe-timer-pill')).toHaveLength(2)
		const stopBtn = screen.getByRole('button', { name: 'Stop Step 1 · 5 min' })
		expect(stopBtn).toHaveTextContent('Stop')
		fireEvent.click(stopBtn)
		expect(onDismissDone).toHaveBeenCalledWith('t1')
	})

	test('focused row exposes group role and re-focuses on seq bump; Escape collapses tray', () => {
		const t1 = makeTimer({ id: 't1', label: 'Step 1 · 5 min' })
		const onExpandedChange = vi.fn()
		const focusSpy = vi.spyOn(HTMLElement.prototype, 'focus')
		const scrollSpy = vi.fn()
		const origScroll = HTMLElement.prototype.scrollIntoView
		HTMLElement.prototype.scrollIntoView = scrollSpy
		try {
			const { rerender } = render(
				<MemoryRouter initialEntries={['/recipes/r1']}>
					<RecipeTimerTray
						timers={[t1]}
						now={100_000}
						expanded
						onExpandedChange={onExpandedChange}
						focusedTimerId="t1"
						focusedSeq={1}
						onPause={vi.fn()}
						onResume={vi.fn()}
						onAddMinute={vi.fn()}
						onCancel={vi.fn()}
						onDismissDone={vi.fn()}
					/>
				</MemoryRouter>,
			)
			const focusedGroup = screen.getByRole('group', { name: 'Step 1 · 5 min' })
			expect(focusedGroup).toHaveAttribute('data-timer-focused', 'true')
			expect(scrollSpy).toHaveBeenCalledTimes(1)
			expect(focusSpy).toHaveBeenCalledTimes(1)

			// Re-tapping the same inline chip bumps focusedSeq and re-focuses the row.
			rerender(
				<MemoryRouter initialEntries={['/recipes/r1']}>
					<RecipeTimerTray
						timers={[t1]}
						now={100_000}
						expanded
						onExpandedChange={onExpandedChange}
						focusedTimerId="t1"
						focusedSeq={2}
						onPause={vi.fn()}
						onResume={vi.fn()}
						onAddMinute={vi.fn()}
						onCancel={vi.fn()}
						onDismissDone={vi.fn()}
					/>
				</MemoryRouter>,
			)
			expect(scrollSpy).toHaveBeenCalledTimes(2)
			expect(focusSpy).toHaveBeenCalledTimes(2)

			fireEvent.keyDown(focusedGroup, { key: 'Escape' })
			expect(onExpandedChange).toHaveBeenCalledWith(false)
		} finally {
			HTMLElement.prototype.scrollIntoView = origScroll
			focusSpy.mockRestore()
		}
	})
})
