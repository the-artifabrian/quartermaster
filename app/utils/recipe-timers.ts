import { z } from 'zod'

export type RecipeTimerStatus = 'running' | 'paused' | 'done'

export type RecipeTimer = {
	id: string
	recipeId: string
	recipeTitle: string
	label: string
	durationSeconds: number
	status: RecipeTimerStatus
	/** Wall-clock epoch ms when a running timer finishes; null when paused. */
	endsAt: number | null
	/** Remaining seconds when paused, or 0 when done. */
	remainingSeconds: number
	createdAt: number
	notified?: boolean
}

export const MAX_TIMER_SECONDS = 86_400

const TimerSchema = z
	.object({
		id: z.string().min(1).max(128),
		recipeId: z.string().min(1),
		recipeTitle: z.string(),
		label: z.string(),
		durationSeconds: z.number().int().positive().max(MAX_TIMER_SECONDS),
		status: z.enum(['running', 'paused', 'done']),
		endsAt: z.number().finite().nullable(),
		remainingSeconds: z.number().finite().nonnegative().max(MAX_TIMER_SECONDS),
		createdAt: z.number().finite(),
		notified: z.boolean().optional(),
	})
	.refine((t) => t.status !== 'running' || t.endsAt !== null, {
		message: 'Running timer requires endsAt',
	})

const TimerListSchema = z.array(TimerSchema)

const STORAGE_PREFIX = 'qm-recipe-timers:v1:'
const STALE_DONE_MS = 24 * 60 * 60 * 1000
export const MAX_TIMERS = 8

export function timerStorageKey(userId: string, householdId: string): string {
	return `${STORAGE_PREFIX}${userId}:${householdId}`
}

function makeTimerId(): string {
	if (
		typeof crypto !== 'undefined' &&
		typeof crypto.randomUUID === 'function'
	) {
		return crypto.randomUUID()
	}
	return `t-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

export function getRemainingSeconds(timer: RecipeTimer, now: number): number {
	if (timer.status === 'done') return 0
	if (timer.status === 'running' && timer.endsAt !== null) {
		return Math.max(0, Math.ceil((timer.endsAt - now) / 1000))
	}
	return Math.max(0, Math.ceil(timer.remainingSeconds))
}

export function formatCountdown(totalSeconds: number): string {
	const safe = Math.max(0, Math.floor(totalSeconds))
	const hours = Math.floor(safe / 3600)
	const minutes = Math.floor((safe % 3600) / 60)
	const seconds = safe % 60
	const pad = (n: number) => String(n).padStart(2, '0')
	if (hours > 0) {
		return `${hours}:${pad(minutes)}:${pad(seconds)}`
	}
	return `${pad(minutes)}:${pad(seconds)}`
}

export function startTimer(
	timers: RecipeTimer[],
	input: {
		id?: string
		recipeId: string
		recipeTitle: string
		label: string
		durationSeconds: number
	},
	now: number,
): {
	timers: RecipeTimer[]
	timer: RecipeTimer | null
	evicted: RecipeTimer[]
} {
	if (!Number.isFinite(input.durationSeconds) || input.durationSeconds <= 0) {
		return { timers, timer: null, evicted: [] }
	}
	const seconds = Math.min(
		MAX_TIMER_SECONDS,
		Math.max(1, Math.round(input.durationSeconds)),
	)
	const id = input.id?.trim() || makeTimerId()
	const timer: RecipeTimer = {
		id,
		recipeId: input.recipeId,
		recipeTitle: input.recipeTitle,
		label: input.label,
		durationSeconds: seconds,
		status: 'running',
		endsAt: now + seconds * 1000,
		remainingSeconds: seconds,
		createdAt: now,
		notified: false,
	}
	const filtered = timers.filter((t) => t.id !== id)
	const overflow = filtered.length - (MAX_TIMERS - 1)
	const evicted = overflow > 0 ? filtered.slice(0, overflow) : []
	const capped = overflow > 0 ? filtered.slice(overflow) : filtered
	return { timers: [...capped, timer], timer, evicted }
}

export function pauseTimer(
	timers: RecipeTimer[],
	id: string,
	now: number,
): RecipeTimer[] {
	let changed = false
	const next = timers.map((timer) => {
		if (timer.id !== id || timer.status !== 'running') return timer
		changed = true
		const remaining = getRemainingSeconds(timer, now)
		if (remaining <= 0) {
			return {
				...timer,
				status: 'done' as const,
				endsAt: null,
				remainingSeconds: 0,
			}
		}
		return {
			...timer,
			status: 'paused' as const,
			endsAt: null,
			remainingSeconds: remaining,
		}
	})
	return changed ? next : timers
}

export function resumeTimer(
	timers: RecipeTimer[],
	id: string,
	now: number,
): RecipeTimer[] {
	let changed = false
	const next = timers.map((timer) => {
		if (timer.id !== id || timer.status !== 'paused') return timer
		changed = true
		const remaining = Math.max(0, Math.ceil(timer.remainingSeconds))
		if (remaining <= 0) {
			return {
				...timer,
				status: 'done' as const,
				endsAt: null,
				remainingSeconds: 0,
			}
		}
		return {
			...timer,
			status: 'running' as const,
			endsAt: now + remaining * 1000,
			remainingSeconds: remaining,
		}
	})
	return changed ? next : timers
}

export function addMinute(
	timers: RecipeTimer[],
	id: string,
	now: number,
): RecipeTimer[] {
	let changed = false
	const maxEndsAt = now + MAX_TIMER_SECONDS * 1000
	const next = timers.map((timer) => {
		if (timer.id !== id) return timer
		if (timer.status === 'running') {
			const baseEndsAt = Math.max(now, timer.endsAt ?? now)
			const endsAt = Math.min(maxEndsAt, baseEndsAt + 60_000)
			if (endsAt === timer.endsAt) return timer
			changed = true
			const remainingSeconds = Math.min(
				MAX_TIMER_SECONDS,
				Math.max(1, Math.ceil((endsAt - now) / 1000)),
			)
			return {
				...timer,
				durationSeconds: Math.min(
					MAX_TIMER_SECONDS,
					timer.durationSeconds + 60,
				),
				endsAt,
				remainingSeconds,
			}
		}
		if (timer.status === 'paused') {
			const current = Math.max(0, Math.ceil(timer.remainingSeconds))
			const remainingSeconds = Math.min(MAX_TIMER_SECONDS, current + 60)
			if (remainingSeconds === current) return timer
			changed = true
			return {
				...timer,
				durationSeconds: Math.min(
					MAX_TIMER_SECONDS,
					timer.durationSeconds + 60,
				),
				remainingSeconds,
			}
		}
		// Done timer: restart for 1 more minute.
		changed = true
		return {
			...timer,
			status: 'running' as const,
			durationSeconds: Math.min(MAX_TIMER_SECONDS, timer.durationSeconds + 60),
			endsAt: now + 60_000,
			remainingSeconds: 60,
			notified: false,
		}
	})
	return changed ? next : timers
}

export function cancelTimer(timers: RecipeTimer[], id: string): RecipeTimer[] {
	const next = timers.filter((timer) => timer.id !== id)
	return next.length === timers.length ? timers : next
}

export function dismissDoneTimer(
	timers: RecipeTimer[],
	id: string,
): RecipeTimer[] {
	const next = timers.filter(
		(timer) => !(timer.id === id && timer.status === 'done'),
	)
	return next.length === timers.length ? timers : next
}

export function tickTimers(
	timers: RecipeTimer[],
	now: number,
): { timers: RecipeTimer[]; newlyDone: RecipeTimer[] } {
	let changed = false
	const newlyDone: RecipeTimer[] = []
	const next = timers.map((timer) => {
		if (timer.status !== 'running' || timer.endsAt === null) return timer
		if (now >= timer.endsAt) {
			changed = true
			const finished: RecipeTimer = {
				...timer,
				status: 'done',
				remainingSeconds: 0,
			}
			newlyDone.push(finished)
			return finished
		}
		return timer
	})
	return { timers: changed ? next : timers, newlyDone }
}

export function markTimersNotified(
	timers: RecipeTimer[],
	ids: Iterable<string>,
): RecipeTimer[] {
	const idSet = new Set(ids)
	if (idSet.size === 0) return timers
	let changed = false
	const next = timers.map((timer) => {
		if (!idSet.has(timer.id) || timer.notified) return timer
		changed = true
		return { ...timer, notified: true }
	})
	return changed ? next : timers
}

export function loadTimers(
	userId: string,
	householdId: string,
	now = Date.now(),
): RecipeTimer[] {
	if (typeof localStorage === 'undefined') return []
	const key = timerStorageKey(userId, householdId)
	let raw: string | null = null
	try {
		raw = localStorage.getItem(key)
	} catch {
		return []
	}
	if (!raw) return []
	try {
		const parsed = TimerListSchema.safeParse(JSON.parse(raw))
		if (!parsed.success) {
			localStorage.removeItem(key)
			return []
		}
		const fresh = parsed.data.filter((timer) => {
			const reference = timer.endsAt ?? timer.createdAt
			return now - reference < STALE_DONE_MS
		})
		const { timers } = tickTimers(fresh, now)
		return timers
	} catch {
		try {
			localStorage.removeItem(key)
		} catch {
			// Ignore storage failures.
		}
		return []
	}
}

export function saveTimers(
	userId: string,
	householdId: string,
	timers: RecipeTimer[],
): void {
	if (typeof localStorage === 'undefined') return
	const key = timerStorageKey(userId, householdId)
	try {
		if (timers.length === 0) {
			localStorage.removeItem(key)
		} else {
			localStorage.setItem(key, JSON.stringify(timers))
		}
	} catch {
		// Full or blocked storage must not break timers in the active view.
	}
}
