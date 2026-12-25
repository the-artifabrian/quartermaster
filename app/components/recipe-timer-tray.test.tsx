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
import { useRecipeTimers } from './recipe-timer-tray.tsx'

function setupEnv() {
	localStorage.clear()
	const timerMessages: string[] = []
	const hapticMessages: string[] = []
	window.webkit = {
		messageHandlers: {
			timer: { postMessage: (msg: string) => timerMessages.push(msg) },
			haptic: { postMessage: (msg: string) => hapticMessages.push(msg) },
		},
	}
	return {
		timerMessages,
		hapticMessages,
		[Symbol.dispose]() {
			vi.useRealTimers()
			vi.unstubAllGlobals()
			localStorage.clear()
			delete window.webkit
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
})
