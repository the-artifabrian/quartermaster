/**
 * @vitest-environment jsdom
 */
import { describe, expect, test } from 'vitest'
import {
	addMinute,
	cancelTimer,
	dismissDoneTimer,
	formatCountdown,
	getRemainingSeconds,
	loadTimers,
	markTimersNotified,
	MAX_TIMER_SECONDS,
	MAX_TIMERS,
	pauseTimer,
	reconcileNativeTimers,
	resumeTimer,
	saveTimers,
	startTimer,
	tickTimers,
	timerStorageKey,
} from './recipe-timers.ts'

function cleanStorage() {
	localStorage.clear()
	return {
		[Symbol.dispose]() {
			localStorage.clear()
		},
	}
}

describe('recipe-timers', () => {
	test('storage keys are strictly scoped by userId and householdId', () => {
		const k1 = timerStorageKey('user-a', 'house-1')
		const k2 = timerStorageKey('user-b', 'house-1')
		const k3 = timerStorageKey('user-a', 'house-2')
		expect(k1).not.toBe(k2)
		expect(k1).not.toBe(k3)
		expect(k2).not.toBe(k3)
	})

	test('startTimer rejects non-positive, NaN, or non-finite durations', () => {
		for (const bad of [0, -10, Number.NaN, Number.POSITIVE_INFINITY]) {
			const res = startTimer(
				[],
				{
					recipeId: 'r1',
					recipeTitle: 'Soup',
					label: 'bad',
					durationSeconds: bad,
				},
				1_000,
			)
			expect(res.timers).toEqual([])
			expect(res.timer).toBeNull()
		}
	})

	test('remaining time comes strictly from wall-clock endsAt - now (no drift)', () => {
		const now = 10_000
		const { timer } = startTimer(
			[],
			{
				recipeId: 'r1',
				recipeTitle: 'Roast Chicken',
				label: 'Step 2 · 12 min',
				durationSeconds: 720,
			},
			now,
		)
		expect(timer).not.toBeNull()
		expect(timer!.endsAt).toBe(now + 720_000)
		expect(getRemainingSeconds(timer!, now)).toBe(720)
		// Jump forward 300.1s (e.g. phone slept)
		expect(getRemainingSeconds(timer!, now + 300_100)).toBe(420)
		// Exactly at endsAt
		expect(getRemainingSeconds(timer!, now + 720_000)).toBe(0)
		// Past endsAt never goes negative
		expect(getRemainingSeconds(timer!, now + 900_000)).toBe(0)
	})

	test('pauseTimer freezes remaining time and resumeTimer recomputes endsAt from current now', () => {
		const t0 = 1_000
		const { timers, timer } = startTimer(
			[],
			{
				id: 't1',
				recipeId: 'r1',
				recipeTitle: 'Pasta',
				label: '10 min',
				durationSeconds: 600,
			},
			t0,
		)
		expect(timer).not.toBeNull()

		const paused = pauseTimer(timers, 't1', t0 + 125_000)
		expect(paused[0]!.status).toBe('paused')
		expect(paused[0]!.endsAt).toBeNull()
		expect(paused[0]!.remainingSeconds).toBe(475)

		// Time passes while paused; remaining stays 475s
		expect(getRemainingSeconds(paused[0]!, t0 + 500_000)).toBe(475)
		expect(tickTimers(paused, t0 + 500_000).newlyDone).toEqual([])

		// Resume sets endsAt relative to resume wall-clock time
		const resumed = resumeTimer(paused, 't1', t0 + 500_000)
		expect(resumed[0]!.status).toBe('running')
		expect(resumed[0]!.endsAt).toBe(t0 + 500_000 + 475_000)
		expect(getRemainingSeconds(resumed[0]!, t0 + 500_000 + 75_000)).toBe(400)
	})

	test('pausing an already-expired running timer transitions it to done instead of paused 0s', () => {
		const { timers } = startTimer(
			[],
			{
				id: 't1',
				recipeId: 'r1',
				recipeTitle: 'Egg',
				label: '3 min',
				durationSeconds: 180,
			},
			0,
		)
		const result = pauseTimer(timers, 't1', 200_000)
		expect(result[0]!.status).toBe('done')
		expect(result[0]!.remainingSeconds).toBe(0)
		expect(result[0]!.endsAt).toBeNull()
	})

	test('addMinute adds 60s to running, paused, and done timers', () => {
		const { timers } = startTimer(
			[],
			{
				id: 't1',
				recipeId: 'r1',
				recipeTitle: 'Bread',
				label: '20 min',
				durationSeconds: 1200,
			},
			10_000,
		)

		const extendedRunning = addMinute(timers, 't1', 20_000)
		expect(extendedRunning[0]!.endsAt).toBe(10_000 + 1_260_000)
		expect(extendedRunning[0]!.durationSeconds).toBe(1260)

		const paused = pauseTimer(extendedRunning, 't1', 20_000)
		const extendedPaused = addMinute(paused, 't1', 30_000)
		expect(extendedPaused[0]!.status).toBe('paused')
		expect(extendedPaused[0]!.remainingSeconds).toBe(1310)

		const done = tickTimers(timers, 10_000 + 1_200_000).timers
		expect(done[0]!.status).toBe('done')
		const restarted = addMinute(done, 't1', 10_000 + 1_205_000)
		expect(restarted[0]!.status).toBe('running')
		expect(restarted[0]!.endsAt).toBe(10_000 + 1_265_000)
		expect(restarted[0]!.notified).toBe(false)
	})

	test('tickTimers fires newlyDone exactly once and preserves reference when unchanged', () => {
		const { timers } = startTimer(
			[],
			{
				id: 't1',
				recipeId: 'r1',
				recipeTitle: 'Tea',
				label: '3 min',
				durationSeconds: 180,
			},
			1_000,
		)

		const before = tickTimers(timers, 100_000)
		expect(before.newlyDone).toEqual([])
		expect(before.timers).toBe(timers)

		const atEnd = tickTimers(timers, 181_000)
		expect(atEnd.newlyDone).toHaveLength(1)
		expect(atEnd.newlyDone[0]!.id).toBe('t1')
		expect(atEnd.timers[0]!.status).toBe('done')
		expect(atEnd.timers[0]!.remainingSeconds).toBe(0)

		const after = tickTimers(atEnd.timers, 200_000)
		expect(after.newlyDone).toEqual([])
		expect(after.timers).toBe(atEnd.timers)

		const notified = markTimersNotified(atEnd.timers, ['t1'])
		expect(notified[0]!.notified).toBe(true)
	})

	test('cancelTimer removes any timer; dismissDoneTimer removes only done timers', () => {
		const r1 = startTimer(
			[],
			{
				id: 't1',
				recipeId: 'r1',
				recipeTitle: 'Soup',
				label: '5 min',
				durationSeconds: 300,
			},
			0,
		)
		const r2 = startTimer(
			r1.timers,
			{
				id: 't2',
				recipeId: 'r1',
				recipeTitle: 'Soup',
				label: '1 min',
				durationSeconds: 60,
			},
			0,
		)
		const ticked = tickTimers(r2.timers, 60_000).timers

		// Dismissing a running timer is a no-op
		expect(dismissDoneTimer(ticked, 't1')).toBe(ticked)
		// Dismissing a done timer removes it
		const dismissed = dismissDoneTimer(ticked, 't2')
		expect(dismissed.map((t) => t.id)).toEqual(['t1'])
		// Cancelling removes a running timer
		expect(cancelTimer(dismissed, 't1')).toEqual([])
	})

	test('persistence round-trips per user/household, handles corruption, and prunes ancient done timers', () => {
		using _storage = cleanStorage()
		const now = 1_700_000_000_000
		const { timers } = startTimer(
			[],
			{
				id: 't1',
				recipeId: 'r1',
				recipeTitle: 'Stew',
				label: '20 min',
				durationSeconds: 1200,
			},
			now,
		)
		saveTimers('u1', 'h1', timers)

		// Different user or household sees nothing
		expect(loadTimers('u2', 'h1', now)).toEqual([])
		expect(loadTimers('u1', 'h2', now)).toEqual([])

		// Same user/household restores timer and resyncs against wall clock
		const loaded = loadTimers('u1', 'h1', now + 600_000)
		expect(loaded).toHaveLength(1)
		expect(loaded[0]!.status).toBe('running')
		expect(getRemainingSeconds(loaded[0]!, now + 600_000)).toBe(600)

		// Expired while away immediately loads as done
		const loadedDone = loadTimers('u1', 'h1', now + 1_300_000)
		expect(loadedDone[0]!.status).toBe('done')

		// Expired > 24h ago is pruned on load
		expect(loadTimers('u1', 'h1', now + 26 * 60 * 60 * 1000)).toEqual([])

		// Corrupt JSON is discarded safely
		localStorage.setItem(timerStorageKey('u1', 'h1'), '{broken')
		expect(loadTimers('u1', 'h1', now)).toEqual([])

		// Saving empty clears storage
		saveTimers('u1', 'h1', [])
		expect(localStorage.getItem(timerStorageKey('u1', 'h1'))).toBeNull()
	})

	test('formatCountdown formats MM:SS and H:MM:SS cleanly', () => {
		expect(formatCountdown(0)).toBe('00:00')
		expect(formatCountdown(-5)).toBe('00:00')
		expect(formatCountdown(45)).toBe('00:45')
		expect(formatCountdown(720)).toBe('12:00')
		expect(formatCountdown(3599)).toBe('59:59')
		expect(formatCountdown(3600)).toBe('1:00:00')
		expect(formatCountdown(3725)).toBe('1:02:05')
	})

	test('caps duration and addMinute at MAX_TIMER_SECONDS (86400s) to match iOS shell limit', () => {
		const now = 10_000
		const { timers, timer } = startTimer(
			[],
			{
				id: 'long',
				recipeId: 'r1',
				recipeTitle: 'Slow Broth',
				label: '25 hrs',
				durationSeconds: 90_000,
			},
			now,
		)
		expect(timer!.durationSeconds).toBe(MAX_TIMER_SECONDS)
		expect(timer!.endsAt).toBe(now + MAX_TIMER_SECONDS * 1000)

		const extended = addMinute(timers, 'long', now)
		expect(extended).toBe(timers)
		expect(extended[0]!.durationSeconds).toBe(MAX_TIMER_SECONDS)
		expect(extended[0]!.endsAt).toBe(now + MAX_TIMER_SECONDS * 1000)
	})

	test('evicting oldest timer past MAX_TIMERS returns it in evicted', () => {
		let timers: ReturnType<typeof startTimer>['timers'] = []
		for (let i = 1; i <= MAX_TIMERS; i++) {
			const res = startTimer(
				timers,
				{
					id: `t${i}`,
					recipeId: 'r1',
					recipeTitle: 'Dish',
					label: `${i} min`,
					durationSeconds: i * 60,
				},
				i * 1_000,
			)
			expect(res.evicted).toEqual([])
			timers = res.timers
		}

		const overflow = startTimer(
			timers,
			{
				id: 't9',
				recipeId: 'r1',
				recipeTitle: 'Dish',
				label: '9 min',
				durationSeconds: 540,
			},
			9_000,
		)
		expect(overflow.timers).toHaveLength(MAX_TIMERS)
		expect(overflow.evicted.map((t) => t.id)).toEqual(['t1'])
		expect(overflow.timers.map((t) => t.id)).not.toContain('t1')
		expect(overflow.timers.map((t) => t.id)).toContain('t9')
	})

	test('loadTimers discards corrupt running timers with endsAt: null', () => {
		using _storage = cleanStorage()
		const now = 1_700_000_000_000
		localStorage.setItem(
			timerStorageKey('u1', 'h1'),
			JSON.stringify([
				{
					id: 'corrupt',
					recipeId: 'r1',
					recipeTitle: 'Soup',
					label: '10 min',
					durationSeconds: 600,
					status: 'running',
					endsAt: null,
					remainingSeconds: 600,
					createdAt: now,
				},
			]),
		)
		expect(loadTimers('u1', 'h1', now)).toEqual([])
		expect(localStorage.getItem(timerStorageKey('u1', 'h1'))).toBeNull()
	})

	test('nativeBacked persists through saveTimers/loadTimers and legacy timers without it still parse', () => {
		using _storage = cleanStorage()
		const now = 1_700_000_000_000
		const { timers } = startTimer(
			[],
			{
				id: 'native-1',
				recipeId: 'r1',
				recipeTitle: 'Roast',
				label: 'Roast · 10 min',
				durationSeconds: 600,
				nativeBacked: true,
			},
			now,
		)
		expect(timers[0]!.nativeBacked).toBe(true)
		saveTimers('u1', 'h1', timers)
		const loaded = loadTimers('u1', 'h1', now)
		expect(loaded[0]!.nativeBacked).toBe(true)

		// Legacy stored timer without nativeBacked still loads cleanly.
		localStorage.setItem(
			timerStorageKey('u1', 'h1'),
			JSON.stringify([
				{
					id: 'legacy-1',
					recipeId: 'r1',
					recipeTitle: 'Soup',
					label: 'Soup · 5 min',
					durationSeconds: 300,
					status: 'running',
					endsAt: now + 300_000,
					remainingSeconds: 300,
					createdAt: now,
				},
			]),
		)
		const legacy = loadTimers('u1', 'h1', now)
		expect(legacy).toHaveLength(1)
		expect(legacy[0]!.id).toBe('legacy-1')
		expect(legacy[0]!.nativeBacked).toBeUndefined()
	})

	test('empty recipeId is valid for orphaned native timers reconstructed from qm:timer-sync', () => {
		using _storage = cleanStorage()
		const now = 1_700_000_000_000
		const { timers } = startTimer(
			[],
			{
				id: 'orphan-1',
				recipeId: '',
				recipeTitle: '',
				label: 'Pasta',
				durationSeconds: 480,
				nativeBacked: true,
			},
			now,
		)
		saveTimers('u1', 'h1', timers)
		const loaded = loadTimers('u1', 'h1', now)
		expect(loaded).toHaveLength(1)
		expect(loaded[0]!.recipeId).toBe('')
		expect(loaded[0]!.nativeBacked).toBe(true)
	})

	test('reconcileNativeTimers removes missing nativeBacked timers, preserves web timers and pendingNativeIds', () => {
		const now = 100_000
		const webTimer = startTimer(
			[],
			{
				id: 'web-1',
				recipeId: 'r1',
				recipeTitle: 'Tea',
				label: 'Tea · 3 min',
				durationSeconds: 180,
			},
			now,
		).timer!
		const cancelledNative = startTimer(
			[],
			{
				id: 'nat-gone',
				recipeId: 'r1',
				recipeTitle: 'Soup',
				label: 'Soup · 10 min',
				durationSeconds: 600,
				nativeBacked: true,
			},
			now,
		).timer!
		const pendingNative = startTimer(
			[],
			{
				id: 'nat-pending',
				recipeId: 'r1',
				recipeTitle: 'Sauce',
				label: 'Sauce · 5 min',
				durationSeconds: 300,
				nativeBacked: true,
			},
			now,
		).timer!

		const next = reconcileNativeTimers(
			[webTimer, cancelledNative, pendingNative],
			[],
			now,
			new Set(['nat-pending']),
		)
		expect(next.map((t) => t.id)).toEqual(['web-1', 'nat-pending'])
	})

	test('reconcileNativeTimers transitions running -> paused with snapshot remainingSeconds or fallback', () => {
		const now = 100_000
		const base = startTimer(
			[],
			{
				id: 'n1',
				recipeId: 'r1',
				recipeTitle: 'Roast',
				label: 'Roast · 10 min',
				durationSeconds: 600,
				nativeBacked: true,
			},
			now,
		).timers

		const pausedWithSnapshot = reconcileNativeTimers(
			base,
			[{ id: 'n1', state: 'paused', remainingSeconds: 412 }],
			now + 50_000,
		)
		expect(pausedWithSnapshot[0]).toMatchObject({
			status: 'paused',
			endsAt: null,
			remainingSeconds: 412,
		})

		const pausedWithFallback = reconcileNativeTimers(
			base,
			[{ id: 'n1', state: 'paused' }],
			now + 125_000,
		)
		expect(pausedWithFallback[0]).toMatchObject({
			status: 'paused',
			endsAt: null,
			remainingSeconds: 475,
		})
	})

	test('reconcileNativeTimers transitions paused -> running using endsAt, remainingSeconds, or existing remaining', () => {
		const now = 200_000
		const paused = pauseTimer(
			startTimer(
				[],
				{
					id: 'n1',
					recipeId: 'r1',
					recipeTitle: 'Bread',
					label: 'Bread · 10 min',
					durationSeconds: 600,
					nativeBacked: true,
				},
				100_000,
			).timers,
			'n1',
			150_000,
		)

		const withEndsAt = reconcileNativeTimers(
			paused,
			[{ id: 'n1', state: 'running', endsAt: now + 321_000 }],
			now,
		)
		expect(withEndsAt[0]).toMatchObject({
			status: 'running',
			endsAt: now + 321_000,
			remainingSeconds: 321,
		})

		const withRemaining = reconcileNativeTimers(
			paused,
			[{ id: 'n1', state: 'running', remainingSeconds: 250 }],
			now,
		)
		expect(withRemaining[0]).toMatchObject({
			status: 'running',
			endsAt: now + 250_000,
			remainingSeconds: 250,
		})

		const withExisting = reconcileNativeTimers(
			paused,
			[{ id: 'n1', state: 'running' }],
			now,
		)
		expect(withExisting[0]).toMatchObject({
			status: 'running',
			endsAt: now + 550_000,
			remainingSeconds: 550,
		})
	})

	test('reconcileNativeTimers transitions running/paused -> alerting as done and notified', () => {
		const now = 100_000
		const running = startTimer(
			[],
			{
				id: 'n1',
				recipeId: 'r1',
				recipeTitle: 'Eggs',
				label: 'Eggs · 3 min',
				durationSeconds: 180,
				nativeBacked: true,
			},
			now,
		).timers

		const alertingFromRunning = reconcileNativeTimers(
			running,
			[{ id: 'n1', state: 'alerting' }],
			now + 180_000,
		)
		expect(alertingFromRunning[0]).toMatchObject({
			status: 'done',
			endsAt: null,
			remainingSeconds: 0,
			notified: true,
		})

		const paused = pauseTimer(running, 'n1', now + 60_000)
		const alertingFromPaused = reconcileNativeTimers(
			paused,
			[{ id: 'n1', state: 'alerting' }],
			now + 180_000,
		)
		expect(alertingFromPaused[0]).toMatchObject({
			status: 'done',
			endsAt: null,
			remainingSeconds: 0,
			notified: true,
		})
	})

	test('reconcileNativeTimers reconstructs unknown active AlarmKit timers across all states', () => {
		const now = 100_000
		const reconstructed = reconcileNativeTimers(
			[],
			[
				{
					id: 'unk-run',
					state: 'running',
					title: 'Simmer sauce',
					endsAt: now + 300_000,
					durationSeconds: 600,
				},
				{
					id: 'unk-pause',
					state: 'paused',
					title: '  ',
					remainingSeconds: 120,
				},
				{
					id: 'unk-alert',
					state: 'alerting',
					title: 'Oven done',
					durationSeconds: 900,
				},
			],
			now,
		)
		expect(reconstructed).toHaveLength(3)
		expect(reconstructed[0]).toMatchObject({
			id: 'unk-run',
			nativeBacked: true,
			recipeId: '',
			recipeTitle: '',
			label: 'Simmer sauce',
			status: 'running',
			endsAt: now + 300_000,
			remainingSeconds: 300,
			durationSeconds: 600,
			notified: false,
		})
		expect(reconstructed[1]).toMatchObject({
			id: 'unk-pause',
			nativeBacked: true,
			recipeId: '',
			recipeTitle: '',
			label: 'Timer',
			status: 'paused',
			endsAt: null,
			remainingSeconds: 120,
			durationSeconds: 120,
			notified: false,
		})
		expect(reconstructed[2]).toMatchObject({
			id: 'unk-alert',
			nativeBacked: true,
			recipeId: '',
			recipeTitle: '',
			label: 'Oven done',
			status: 'done',
			endsAt: null,
			remainingSeconds: 0,
			durationSeconds: 900,
			notified: true,
		})
	})

	test('reconcileNativeTimers returns exact same array reference when nothing changed', () => {
		const now = 100_000
		const running = startTimer(
			[],
			{
				id: 'n1',
				recipeId: 'r1',
				recipeTitle: 'Stew',
				label: 'Stew · 10 min',
				durationSeconds: 600,
				nativeBacked: true,
			},
			now,
		).timers
		const same = reconcileNativeTimers(
			running,
			[{ id: 'n1', state: 'running', endsAt: now + 600_000 }],
			now,
		)
		expect(same).toBe(running)
	})

	test('reconcileNativeTimers keeps locally-done timer as done when stale running snapshot has endsAt <= now', () => {
		const now = 200_000
		const doneTimer = {
			...startTimer(
				[],
				{
					id: 'n1',
					recipeId: 'r1',
					recipeTitle: 'Eggs',
					label: 'Eggs · 1 min',
					durationSeconds: 60,
					nativeBacked: true,
				},
				140_000,
			).timer!,
			status: 'done' as const,
			endsAt: null,
			remainingSeconds: 0,
			notified: true,
		}
		const same = reconcileNativeTimers(
			[doneTimer],
			[{ id: 'n1', state: 'running', endsAt: now - 500 }],
			now,
		)
		expect(same[0]!.status).toBe('done')
	})

	test('reconcileNativeTimers falls back to durationSeconds for paused orphan without remainingSeconds', () => {
		const now = 100_000
		const reconstructed = reconcileNativeTimers(
			[],
			[
				{
					id: 'p-orphan',
					state: 'paused',
					title: 'Rest',
					durationSeconds: 180,
				},
			],
			now,
		)
		expect(reconstructed[0]).toMatchObject({
			status: 'paused',
			remainingSeconds: 180,
			durationSeconds: 180,
		})
	})
})
