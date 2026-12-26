/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from '@testing-library/react'
import { StrictMode, type ReactNode } from 'react'
import { describe, expect, test, vi } from 'vitest'
import {
	MAX_TIMERS,
	saveTimers,
	startTimer,
	timerStorageKey,
} from '#app/utils/recipe-timers.ts'
import {
	TIMER_RESULT_EVENT,
	TIMER_SYNC_EVENT,
} from '#app/utils/shell-bridge.ts'
import { useRecipeTimers } from './recipe-timer-tray.tsx'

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
