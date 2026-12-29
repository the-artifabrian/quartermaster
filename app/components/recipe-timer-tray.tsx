import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useRef,
	useState,
} from 'react'
import { Link, useLocation } from 'react-router'
import { Icon } from '#app/components/ui/icon.tsx'
import { showUndoToast } from '#app/components/undo-delete.tsx'
import { cn } from '#app/utils/misc.tsx'
import {
	addMinute,
	cancelTimer,
	dismissDoneTimer,
	formatCountdown,
	getRemainingSeconds,
	loadTimers,
	markTimersNotified,
	MAX_TIMERS,
	pauseTimer,
	type RecipeTimer,
	reconcileNativeTimers,
	resumeTimer,
	saveTimers,
	startTimer,
	tickTimers,
	timerRecipeHref,
	timerStorageKey,
} from '#app/utils/recipe-timers.ts'
import {
	cancelShellTimer,
	haptic,
	hasNativeSystemTimers,
	hasNativeSystemTimerSync,
	listenForShellTimerResult,
	listenForShellTimerSync,
	pauseShellTimer,
	readShellTimers,
	resumeShellTimer,
	scheduleShellTimer,
	stopShellTimer,
} from '#app/utils/shell-bridge.ts'

function playTimerChime() {
	if (typeof window === 'undefined') return
	try {
		const AudioCtor =
			window.AudioContext ??
			(window as unknown as { webkitAudioContext?: typeof AudioContext })
				.webkitAudioContext
		if (typeof AudioCtor !== 'function') return
		const ctx = new AudioCtor()
		const start = ctx.currentTime
		const notes = [
			{ freq: 523.25, offset: 0, dur: 0.28 },
			{ freq: 659.25, offset: 0.18, dur: 0.36 },
		]
		for (const note of notes) {
			const osc = ctx.createOscillator()
			const gain = ctx.createGain()
			osc.type = 'sine'
			osc.frequency.setValueAtTime(note.freq, start + note.offset)
			gain.gain.setValueAtTime(0.001, start + note.offset)
			gain.gain.exponentialRampToValueAtTime(0.12, start + note.offset + 0.03)
			gain.gain.exponentialRampToValueAtTime(
				0.001,
				start + note.offset + note.dur,
			)
			osc.connect(gain)
			gain.connect(ctx.destination)
			osc.start(start + note.offset)
			osc.stop(start + note.offset + note.dur + 0.02)
		}
		window.setTimeout(() => {
			void ctx.close().catch(() => {})
		}, 1200)
	} catch {
		// Audio playback may be unavailable or blocked; timer UI still shows Done.
	}
}

function notifyBrowserIfGranted(timer: RecipeTimer) {
	if (typeof Notification === 'undefined') return
	if (Notification.permission !== 'granted') return
	try {
		new Notification('Timer done', {
			body: timer.label,
			tag: `qm-timer-${timer.id}`,
		})
	} catch {
		// Notifications can fail in restricted contexts; ignore silently.
	}
}

function announceDoneTimers(done: RecipeTimer[]) {
	// AlarmKit owns the alert sound and vibration for nativeBacked timers.
	const webDone = done.filter((t) => !t.nativeBacked)
	if (webDone.length === 0) return
	playTimerChime()
	haptic('success')
	for (const timer of webDone) {
		notifyBrowserIfGranted(timer)
	}
}

type ScopedTimers = {
	scopeKey: string
	timers: RecipeTimer[]
}

export type StartRecipeTimerInput = {
	recipeId: string
	recipeTitle: string
	label: string
	durationSeconds: number
	durationLabel?: string
	mealId?: string
	mealItemId?: string
}

const STEP_LABEL_NEW_RE = /^(?:(.+?)\s*·\s*)?Step\s+(\d+)\s*·\s*(.+)$/i
const STEP_LABEL_LEGACY_RE = /^(?:(.+?)\s*·\s*)?Step\s+(\d+)\s*\((.+)\)$/i

function parseStepLabel(label: string): {
	prefix?: string
	stepNumber: number
	durationLabel: string
} | null {
	const trimmed = label.trim()
	const modern = STEP_LABEL_NEW_RE.exec(trimmed)
	if (modern) {
		return {
			...(modern[1]?.trim() ? { prefix: modern[1].trim() } : {}),
			stepNumber: Number(modern[2]),
			durationLabel: modern[3]!.trim(),
		}
	}
	const legacy = STEP_LABEL_LEGACY_RE.exec(trimmed)
	if (legacy) {
		return {
			...(legacy[1]?.trim() ? { prefix: legacy[1].trim() } : {}),
			stepNumber: Number(legacy[2]),
			durationLabel: legacy[3]!.trim(),
		}
	}
	return null
}

function isOnRecipePage(recipeId: string, pathname?: string): boolean {
	if (!recipeId || !pathname) return false
	const clean = pathname.replace(/\/+$/, '')
	return clean === `/recipes/${recipeId}`
}

/**
 * Formats a timer label as **`Step N · dur`** primary, with the Recipe title
 * shown as secondary context only when viewing another route. Normalizes
 * legacy `"Title · Step N (dur)"` timers and AlarmKit-reconstructed
 * `"Title · Step N · dur"` timers.
 */
export function formatTimerLabel(
	timer: Pick<RecipeTimer, 'recipeId' | 'recipeTitle' | 'label'>,
	currentPathname?: string,
): {
	primary: string
	short: string
	secondary: string | null
} {
	const parsed = parseStepLabel(timer.label)
	const primary = parsed
		? `Step ${parsed.stepNumber} · ${parsed.durationLabel}`
		: timer.label
	const short = parsed ? `Step ${parsed.stepNumber}` : timer.label
	const recipeTitle = timer.recipeTitle.trim() || parsed?.prefix?.trim() || ''
	const showRecipeTitle =
		Boolean(recipeTitle) && !isOnRecipePage(timer.recipeId, currentPathname)
	return {
		primary,
		short,
		secondary: showRecipeTitle ? recipeTitle : null,
	}
}

/**
 * Finds an active (running or paused) timer matching the same Recipe, step,
 * and immutable duration cue label so tapping an already-running cue focuses
 * it instead of spawning duplicate timers — and extending a timer with `+1m`
 * never collides with another cue of the longer duration on the same step.
 */
export function findExistingTimerForCue(
	timers: readonly RecipeTimer[],
	cue: {
		recipeId: string
		stepNumber: number
		durationLabel: string
		durationSeconds?: number
	},
): RecipeTimer | undefined {
	return timers.find((timer) => {
		if (timer.status === 'done') return false
		if (timer.recipeId !== cue.recipeId) return false
		const parsed = parseStepLabel(timer.label)
		if (!parsed || parsed.stepNumber !== cue.stepNumber) return false
		return (
			parsed.durationLabel.toLowerCase() === cue.durationLabel.toLowerCase()
		)
	})
}

/**
 * Picks the timer featured in the collapsed sticky pill: ringing (`done`)
 * first, then shortest `running`, then shortest `paused`.
 */
export function selectFeaturedTimer(
	timers: readonly RecipeTimer[],
	now: number,
): RecipeTimer | null {
	if (timers.length === 0) return null
	const done = timers.find((t) => t.status === 'done')
	if (done) return done

	const byRemaining = (a: RecipeTimer, b: RecipeTimer) =>
		getRemainingSeconds(a, now) - getRemainingSeconds(b, now)

	const running = timers.filter((t) => t.status === 'running').sort(byRemaining)
	if (running.length > 0) return running[0]!

	const paused = timers.filter((t) => t.status === 'paused').sort(byRemaining)
	return paused[0] ?? timers[0]!
}

function shellTimerTitle(timer: {
	recipeTitle: string
	label: string
}): string {
	const recipeTitle = timer.recipeTitle.trim()
	if (!recipeTitle || timer.label.includes(recipeTitle)) return timer.label
	return `${recipeTitle} · ${timer.label}`
}

function createNativeTimerId(): string {
	if (
		typeof crypto !== 'undefined' &&
		typeof crypto.randomUUID === 'function'
	) {
		return crypto.randomUUID()
	}
	return `timer-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

type PendingNativeTimer = {
	input: StartRecipeTimerInput
	startedAt: number
}

export function useRecipeTimers({
	userId,
	householdId,
}: {
	userId: string
	householdId: string
}) {
	const scopeKey = `${userId}:${householdId}`
	const [state, setState] = useState<ScopedTimers>(() => ({
		scopeKey,
		timers: [],
	}))
	const [now, setNow] = useState(() => Date.now())
	const timersRef = useRef<ScopedTimers>({ scopeKey, timers: [] })
	const scopeRef = useRef({ userId, householdId, scopeKey })
	scopeRef.current = { userId, householdId, scopeKey }
	const pendingNativeTimersRef = useRef<Map<string, PendingNativeTimer>>(
		new Map(),
	)
	const pendingNativeReschedulesRef = useRef<Set<string>>(new Set())

	// Never expose timers from a previous user/household during render while
	// the restore effect for the new scope has not run yet.
	const timers = state.scopeKey === scopeKey ? state.timers : []

	const readCurrent = useCallback(() => {
		return timersRef.current.scopeKey === scopeRef.current.scopeKey
			? timersRef.current.timers
			: []
	}, [])

	const getPendingNativeIds = useCallback(() => {
		const ids = new Set<string>(pendingNativeTimersRef.current.keys())
		for (const id of pendingNativeReschedulesRef.current) {
			ids.add(id)
		}
		return ids
	}, [])

	const commit = useCallback(
		(next: RecipeTimer[], { persist }: { persist: boolean }) => {
			const { userId: u, householdId: h, scopeKey: k } = scopeRef.current
			timersRef.current = { scopeKey: k, timers: next }
			setState({ scopeKey: k, timers: next })
			if (persist) {
				saveTimers(u, h, next)
			}
		},
		[],
	)

	// Restore and resync against wall-clock time (and native AlarmKit state, if
	// available) on mount / scope change. Only write back when reconciliation
	// changed state or an unnotified done timer had to be marked notified.
	useEffect(() => {
		pendingNativeTimersRef.current.clear()
		pendingNativeReschedulesRef.current.clear()
		const currentNow = Date.now()
		let restored = loadTimers(userId, householdId, currentNow)
		let changed = false
		if (hasNativeSystemTimerSync()) {
			const initialNative = readShellTimers()
			if (initialNative !== null) {
				const reconciled = reconcileNativeTimers(
					restored,
					initialNative,
					currentNow,
				)
				if (reconciled !== restored) {
					restored = reconciled
					changed = true
				}
			}
		}
		setNow(currentNow)
		const unnotified = restored.filter(
			(t) => t.status === 'done' && !t.notified,
		)
		if (unnotified.length > 0) {
			const marked = markTimersNotified(
				restored,
				unnotified.map((t) => t.id),
			)
			timersRef.current = { scopeKey, timers: marked }
			setState({ scopeKey, timers: marked })
			saveTimers(userId, householdId, marked)
			announceDoneTimers(unnotified)
		} else {
			timersRef.current = { scopeKey, timers: restored }
			setState({ scopeKey, timers: restored })
			if (changed) {
				saveTimers(userId, householdId, restored)
			}
		}
	}, [userId, householdId, scopeKey])

	// Sync changes made in other tabs for the same user/household without
	// clobbering or re-announcing.
	useEffect(() => {
		const storageKey = timerStorageKey(userId, householdId)
		const handleStorage = (event: StorageEvent) => {
			if (event.key !== null && event.key !== storageKey) return
			const currentNow = Date.now()
			const synced = loadTimers(userId, householdId, currentNow)
			setNow(currentNow)
			timersRef.current = { scopeKey, timers: synced }
			setState({ scopeKey, timers: synced })
		}
		window.addEventListener('storage', handleStorage)
		return () => window.removeEventListener('storage', handleStorage)
	}, [userId, householdId, scopeKey])

	// Reconcile against authoritative iOS 26+ AlarmKit snapshots.
	useEffect(() => {
		return listenForShellTimerSync((snapshots) => {
			if (!hasNativeSystemTimerSync()) return
			const currentNow = Date.now()
			setNow(currentNow)
			const current = readCurrent()
			const reconciled = reconcileNativeTimers(
				current,
				snapshots,
				currentNow,
				getPendingNativeIds(),
			)
			if (reconciled !== current) {
				commit(reconciled, { persist: true })
			}
		})
	}, [readCurrent, commit, getPendingNativeIds])

	const resync = useCallback(() => {
		const currentNow = Date.now()
		setNow(currentNow)
		const current = readCurrent()
		const { timers: next, newlyDone } = tickTimers(current, currentNow)
		if (newlyDone.length > 0) {
			const marked = markTimersNotified(
				next,
				newlyDone.map((t) => t.id),
			)
			commit(marked, { persist: true })
			announceDoneTimers(newlyDone)
		}
	}, [readCurrent, commit])

	const hasRunning = timers.some((t) => t.status === 'running')

	// Tick UI from wall-clock endsAt only while at least one timer is running.
	useEffect(() => {
		if (!hasRunning) return
		const interval = window.setInterval(resync, 500)
		return () => window.clearInterval(interval)
	}, [hasRunning, resync])

	// Always resync when returning from another tab or backgrounded app.
	useEffect(() => {
		const handleVisibility = () => {
			if (document.visibilityState === 'visible') resync()
		}
		document.addEventListener('visibilitychange', handleVisibility)
		window.addEventListener('focus', resync)
		return () => {
			document.removeEventListener('visibilitychange', handleVisibility)
			window.removeEventListener('focus', resync)
		}
	}, [resync])

	const startWebTimer = useCallback(
		(
			input: StartRecipeTimerInput,
			options: { id?: string; postToShell: boolean },
		) => {
			const currentNow = Date.now()
			setNow(currentNow)
			const {
				timers: next,
				timer,
				evicted,
			} = startTimer(
				readCurrent(),
				options.id ? { ...input, id: options.id } : input,
				currentNow,
			)
			if (!timer) return
			commit(next, { persist: true })
			haptic('selection')
			if (options.postToShell) {
				for (const dropped of evicted) {
					cancelShellTimer(dropped.id)
				}
				scheduleShellTimer({
					id: timer.id,
					title: shellTimerTitle(timer),
					seconds: timer.durationSeconds,
				})
			}
		},
		[readCurrent, commit],
	)

	// Listen for native AlarmKit schedule outcomes on iOS 26+.
	useEffect(() => {
		return listenForShellTimerResult(({ id, status }) => {
			if (pendingNativeReschedulesRef.current.has(id)) {
				pendingNativeReschedulesRef.current.delete(id)
				if (status !== 'scheduled') {
					// Reschedule failed or permission was revoked: clear nativeBacked
					// so the Web chime and browser Notification still fire locally.
					const current = readCurrent()
					const next = current.map((timer) => {
						if (timer.id !== id || !timer.nativeBacked) return timer
						const { nativeBacked: _, ...webTimer } = timer
						return webTimer
					})
					if (next.some((t, i) => t !== current[i])) {
						commit(next, { persist: true })
					}
				}
				return
			}
			const pending = pendingNativeTimersRef.current.get(id)
			if (!pending) return
			pendingNativeTimersRef.current.delete(id)
			if (status === 'scheduled') {
				const currentNow = Date.now()
				setNow(currentNow)
				const {
					timers: started,
					timer,
					evicted,
				} = startTimer(
					readCurrent(),
					{ ...pending.input, id, nativeBacked: true },
					pending.startedAt,
				)
				if (!timer) return
				const { timers: ticked, newlyDone } = tickTimers(started, currentNow)
				const finalTimers =
					newlyDone.length > 0
						? markTimersNotified(
								ticked,
								newlyDone.map((t) => t.id),
							)
						: ticked
				commit(finalTimers, { persist: true })
				for (const dropped of evicted) {
					pendingNativeReschedulesRef.current.delete(dropped.id)
					cancelShellTimer(dropped.id)
				}
				haptic('success')
			} else {
				// Fall back to the in-app web timer without re-posting schedule.
				startWebTimer(pending.input, { id, postToShell: false })
			}
		})
	}, [readCurrent, commit, startWebTimer])

	const hasPendingCue = useCallback(
		(cue: { recipeId: string; stepNumber: number; durationLabel: string }) => {
			for (const pending of pendingNativeTimersRef.current.values()) {
				if (pending.input.recipeId !== cue.recipeId) continue
				const parsed = parseStepLabel(pending.input.label)
				if (
					parsed &&
					parsed.stepNumber === cue.stepNumber &&
					parsed.durationLabel.toLowerCase() === cue.durationLabel.toLowerCase()
				) {
					return true
				}
			}
			return false
		},
		[],
	)

	const start = useCallback(
		(input: StartRecipeTimerInput) => {
			if (hasNativeSystemTimers()) {
				for (const pending of pendingNativeTimersRef.current.values()) {
					if (
						pending.input.recipeId === input.recipeId &&
						pending.input.label === input.label
					) {
						return
					}
				}
				const id = createNativeTimerId()
				pendingNativeTimersRef.current.set(id, { input, startedAt: Date.now() })
				const posted = scheduleShellTimer({
					id,
					title: shellTimerTitle(input),
					seconds: input.durationSeconds,
				})
				if (!posted) {
					pendingNativeTimersRef.current.delete(id)
					startWebTimer(input, { id, postToShell: false })
				}
				return
			}
			startWebTimer(input, { postToShell: true })
		},
		[startWebTimer],
	)

	const pause = useCallback(
		(id: string) => {
			const currentNow = Date.now()
			setNow(currentNow)
			const current = readCurrent()
			const next = pauseTimer(current, id, currentNow)
			if (next === current) return
			commit(next, { persist: true })
			haptic('selection')
			const updated = next.find((t) => t.id === id)
			if (updated?.nativeBacked && updated.status === 'paused') {
				if (hasNativeSystemTimerSync()) {
					pauseShellTimer(id)
				} else {
					pendingNativeReschedulesRef.current.delete(id)
					cancelShellTimer(id)
				}
			} else if (!hasNativeSystemTimers()) {
				cancelShellTimer(id)
			}
		},
		[readCurrent, commit],
	)

	const resume = useCallback(
		(id: string) => {
			const currentNow = Date.now()
			setNow(currentNow)
			const current = readCurrent()
			const next = resumeTimer(current, id, currentNow)
			if (next === current) return
			commit(next, { persist: true })
			haptic('selection')
			const resumed = next.find((t) => t.id === id)
			if (resumed?.nativeBacked && resumed.status === 'running') {
				if (hasNativeSystemTimerSync()) {
					resumeShellTimer(id)
				} else {
					pendingNativeReschedulesRef.current.add(id)
					const posted = scheduleShellTimer({
						id: resumed.id,
						title: shellTimerTitle(resumed),
						seconds: getRemainingSeconds(resumed, currentNow),
					})
					if (!posted) pendingNativeReschedulesRef.current.delete(id)
				}
			} else if (
				!hasNativeSystemTimers() &&
				resumed &&
				resumed.status === 'running'
			) {
				scheduleShellTimer({
					id: resumed.id,
					title: shellTimerTitle(resumed),
					seconds: getRemainingSeconds(resumed, currentNow),
				})
			}
		},
		[readCurrent, commit],
	)

	const extendMinute = useCallback(
		(id: string) => {
			const currentNow = Date.now()
			setNow(currentNow)
			const current = readCurrent()
			const next = addMinute(current, id, currentNow)
			if (next === current) return
			commit(next, { persist: true })
			haptic('selection')
			const updated = next.find((t) => t.id === id)
			if (updated?.nativeBacked && updated.status === 'running') {
				pendingNativeReschedulesRef.current.add(id)
				const posted = scheduleShellTimer({
					id: updated.id,
					title: shellTimerTitle(updated),
					seconds: getRemainingSeconds(updated, currentNow),
				})
				if (!posted) pendingNativeReschedulesRef.current.delete(id)
			} else if (
				!hasNativeSystemTimers() &&
				updated &&
				updated.status === 'running'
			) {
				scheduleShellTimer({
					id: updated.id,
					title: shellTimerTitle(updated),
					seconds: getRemainingSeconds(updated, currentNow),
				})
			}
		},
		[readCurrent, commit],
	)

	const cancel = useCallback(
		(id: string): RecipeTimer | null => {
			const current = readCurrent()
			const removed = current.find((t) => t.id === id) ?? null
			const next = cancelTimer(current, id)
			if (next === current) return null
			pendingNativeReschedulesRef.current.delete(id)
			commit(next, { persist: true })
			haptic('light')
			if (removed?.nativeBacked || !hasNativeSystemTimers()) {
				cancelShellTimer(id)
			}
			return removed
		},
		[readCurrent, commit],
	)

	const restore = useCallback(
		(timer: RecipeTimer) => {
			const currentNow = Date.now()
			setNow(currentNow)
			const current = readCurrent()
			const filtered = current.filter((t) => t.id !== timer.id)
			const overflow = filtered.length - (MAX_TIMERS - 1)
			const evicted = overflow > 0 ? filtered.slice(0, overflow) : []
			const capped = overflow > 0 ? filtered.slice(overflow) : filtered

			let restored: RecipeTimer = timer
			let expiredWebDone: RecipeTimer | null = null
			if (timer.status === 'running' && timer.endsAt !== null) {
				if (timer.endsAt <= currentNow) {
					// Strip nativeBacked so qm:timer-sync cannot delete an expired
					// restored timer, and chime/notify once locally.
					const { nativeBacked: _, ...webTimer } = timer
					expiredWebDone = {
						...webTimer,
						status: 'done',
						endsAt: null,
						remainingSeconds: 0,
						notified: false,
					}
					restored = { ...expiredWebDone, notified: true }
				} else {
					restored = {
						...timer,
						remainingSeconds: getRemainingSeconds(timer, currentNow),
					}
				}
			} else if (
				timer.status === 'paused' &&
				timer.nativeBacked &&
				hasNativeSystemTimerSync()
			) {
				// AlarmKit cannot atomically restore a cancelled timer in paused
				// state without risking a schedule/pause race; keep it web-backed
				// so qm:timer-sync will not silently delete it.
				const { nativeBacked: _, ...webTimer } = timer
				restored = webTimer
			}

			commit([...capped, restored], { persist: true })
			for (const dropped of evicted) {
				pendingNativeReschedulesRef.current.delete(dropped.id)
				cancelShellTimer(dropped.id)
			}
			if (expiredWebDone) {
				announceDoneTimers([expiredWebDone])
				return
			}
			haptic('selection')
			if (restored.status === 'running') {
				const seconds = getRemainingSeconds(restored, currentNow)
				if (restored.nativeBacked) {
					pendingNativeReschedulesRef.current.add(restored.id)
					const posted = scheduleShellTimer({
						id: restored.id,
						title: shellTimerTitle(restored),
						seconds,
					})
					if (!posted) pendingNativeReschedulesRef.current.delete(restored.id)
				} else if (!hasNativeSystemTimers()) {
					scheduleShellTimer({
						id: restored.id,
						title: shellTimerTitle(restored),
						seconds,
					})
				}
			}
		},
		[readCurrent, commit],
	)

	const dismissDone = useCallback(
		(id: string) => {
			const current = readCurrent()
			const removed = current.find((t) => t.id === id)
			const next = dismissDoneTimer(current, id)
			if (next === current) return
			pendingNativeReschedulesRef.current.delete(id)
			commit(next, { persist: true })
			haptic('light')
			if (removed?.nativeBacked) {
				if (hasNativeSystemTimerSync()) {
					stopShellTimer(id)
				} else {
					cancelShellTimer(id)
				}
			} else if (!hasNativeSystemTimers()) {
				cancelShellTimer(id)
			}
		},
		[readCurrent, commit],
	)

	return {
		timers,
		now,
		start,
		hasPendingCue,
		pause,
		resume,
		extendMinute,
		cancel,
		restore,
		dismissDone,
	}
}

type RecipeTimersValue = ReturnType<typeof useRecipeTimers> & {
	focusTimer: (id: string) => void
}

const RecipeTimersContext = createContext<RecipeTimersValue | null>(null)

function ActiveRecipeTimersProvider({
	userId,
	householdId,
	children,
}: {
	userId: string
	householdId: string
	children: ReactNode
}) {
	const recipeTimers = useRecipeTimers({ userId, householdId })
	const [expanded, setExpanded] = useState(false)
	const [focusedTarget, setFocusedTarget] = useState<{
		id: string
		seq: number
	} | null>(null)
	const returnFocusRef = useRef<HTMLElement | null>(null)
	const focusTimer = useCallback((id: string) => {
		haptic('selection')
		if (
			typeof document !== 'undefined' &&
			document.activeElement instanceof HTMLElement
		) {
			returnFocusRef.current = document.activeElement
		}
		setExpanded(true)
		setFocusedTarget((current) => ({ id, seq: (current?.seq ?? 0) + 1 }))
	}, [])
	const handleExpandedChange = useCallback((next: boolean) => {
		setExpanded(next)
		if (!next) {
			setFocusedTarget(null)
			const opener = returnFocusRef.current
			returnFocusRef.current = null
			if (opener?.isConnected) {
				requestAnimationFrame(() => opener.focus({ preventScroll: true }))
			}
		}
	}, [])
	const handleCancel = useCallback(
		(id: string) => {
			setFocusedTarget((current) => (current?.id === id ? null : current))
			const removed = recipeTimers.cancel(id)
			const canUndo =
				removed !== null &&
				removed.status !== 'done' &&
				!(
					removed.status === 'paused' &&
					removed.nativeBacked &&
					hasNativeSystemTimerSync()
				)
			if (canUndo && removed) {
				const pathname =
					typeof window !== 'undefined' ? window.location.pathname : undefined
				const label = formatTimerLabel(removed, pathname).primary
				showUndoToast({
					key: `timer-stop:${removed.id}`,
					message: `Stopped ${label}`,
					onUndo: () => {
						recipeTimers.restore(removed)
					},
				})
			}
		},
		[recipeTimers],
	)
	const handleDismissDone = useCallback(
		(id: string) => {
			setFocusedTarget((current) => (current?.id === id ? null : current))
			recipeTimers.dismissDone(id)
		},
		[recipeTimers],
	)
	const value: RecipeTimersValue = {
		...recipeTimers,
		focusTimer,
	}
	return (
		<RecipeTimersContext value={value}>
			{children}
			<RecipeTimerTray
				timers={recipeTimers.timers}
				now={recipeTimers.now}
				expanded={expanded}
				onExpandedChange={handleExpandedChange}
				focusedTimerId={focusedTarget?.id ?? null}
				focusedSeq={focusedTarget?.seq ?? 0}
				onPause={recipeTimers.pause}
				onResume={recipeTimers.resume}
				onAddMinute={recipeTimers.extendMinute}
				onCancel={handleCancel}
				onDismissDone={handleDismissDone}
			/>
		</RecipeTimersContext>
	)
}

/**
 * Provides cooking timer state app-wide and renders `RecipeTimerTray` across
 * all signed-in routes so tapping the Dynamic Island always lands on visible
 * Pause / +1m / Cancel / Stop controls.
 */
export function RecipeTimersProvider({
	userId,
	householdId,
	children,
}: {
	userId: string | null
	householdId: string | null
	children: ReactNode
}) {
	if (!userId || !householdId) {
		return <>{children}</>
	}
	return (
		<ActiveRecipeTimersProvider userId={userId} householdId={householdId}>
			{children}
		</ActiveRecipeTimersProvider>
	)
}

export function useRecipeTimersContext(): RecipeTimersValue {
	const value = useContext(RecipeTimersContext)
	if (!value) {
		throw new Error(
			'useRecipeTimersContext must be used within a RecipeTimersProvider',
		)
	}
	return value
}

export function RecipeTimerTray({
	timers,
	now,
	expanded: controlledExpanded,
	onExpandedChange,
	focusedTimerId,
	focusedSeq = 0,
	onPause,
	onResume,
	onAddMinute,
	onCancel,
	onDismissDone,
}: {
	timers: RecipeTimer[]
	now: number
	expanded?: boolean
	onExpandedChange?: (expanded: boolean) => void
	focusedTimerId?: string | null
	focusedSeq?: number
	onPause: (id: string) => void
	onResume: (id: string) => void
	onAddMinute: (id: string) => void
	onCancel: (id: string) => void
	onDismissDone: (id: string) => void
}) {
	const location = useLocation()
	const [uncontrolledExpanded, setUncontrolledExpanded] = useState(false)
	const expanded = controlledExpanded ?? uncontrolledExpanded
	const setExpanded = onExpandedChange ?? setUncontrolledExpanded

	// Persistent live region announces completed timers without dynamically
	// toggling role="status" on existing pill nodes.
	const announcedDoneIdsRef = useRef<Set<string>>(new Set())
	const [liveAnnouncement, setLiveAnnouncement] = useState('')
	useEffect(() => {
		const doneTimers = timers.filter((t) => t.status === 'done')
		const currentDoneIds = new Set(doneTimers.map((t) => t.id))
		const newlyFinished = doneTimers.filter(
			(t) => !announcedDoneIdsRef.current.has(t.id),
		)
		announcedDoneIdsRef.current = currentDoneIds
		if (newlyFinished.length > 0) {
			setLiveAnnouncement(
				newlyFinished
					.map((t) => `${formatTimerLabel(t, location.pathname).primary} done`)
					.join('. '),
			)
			// Auto-expand whenever any timer reaches done (ringing).
			setExpanded(true)
		}
		if (timers.length === 0) {
			setExpanded(false)
		}
	}, [timers, location.pathname, setExpanded])

	const focusedRowRef = useRef<HTMLDivElement>(null)
	const summaryButtonRef = useRef<HTMLButtonElement>(null)
	const restoreSummaryOnCollapseRef = useRef(false)
	useEffect(() => {
		if (expanded && focusedTimerId) {
			focusedRowRef.current?.scrollIntoView({ block: 'nearest' })
			focusedRowRef.current?.focus({ preventScroll: true })
		} else if (!expanded && restoreSummaryOnCollapseRef.current) {
			restoreSummaryOnCollapseRef.current = false
			summaryButtonRef.current?.focus({ preventScroll: true })
		}
	}, [expanded, focusedTimerId, focusedSeq])

	if (timers.length === 0) return null

	const featured = selectFeaturedTimer(timers, now)!
	const featuredLabel = formatTimerLabel(featured, location.pathname)
	const featuredRemaining = getRemainingSeconds(featured, now)
	const featuredIsDone = featured.status === 'done'
	const featuredIsPaused = featured.status === 'paused'
	const extraCount = timers.length - 1
	const hasDone = timers.some((t) => t.status === 'done')

	return (
		<div
			data-floating-timers=""
			data-has-done={hasDone ? 'true' : undefined}
			data-testid="recipe-timer-tray"
			data-expanded={expanded ? 'true' : 'false'}
			role="region"
			aria-label="Cooking timers"
			className={cn(
				'fixed inset-x-3 bottom-(--floating-timers-bottom) flex flex-col gap-2 md:inset-x-auto md:right-3 md:w-full md:max-w-sm print:hidden',
				hasDone ? 'z-70' : 'z-40',
			)}
		>
			<div role="status" aria-live="polite" className="sr-only">
				{liveAnnouncement}
			</div>
			{expanded ? (
				<div
					className="qm-glass text-foreground overflow-hidden rounded-[24px]"
					onKeyDown={(event) => {
						if (event.key === 'Escape') {
							event.stopPropagation()
							if (!focusedTimerId) {
								restoreSummaryOnCollapseRef.current = true
							}
							setExpanded(false)
						}
					}}
				>
					<div className="border-border/40 flex items-center justify-between border-b px-3 py-1.5">
						<span className="text-foreground/75 text-label font-semibold">
							{timers.length === 1 ? 'Timer' : `Timers (${timers.length})`}
						</span>
						<button
							type="button"
							onClick={() => setExpanded(false)}
							aria-label="Collapse timers"
							className="text-foreground/75 hover:text-foreground desktop:min-h-8 desktop:px-2 -mr-1.5 flex min-h-11 items-center gap-1 rounded-full px-2.5 text-sm font-medium transition-colors"
						>
							Hide
							<Icon name="chevron-down" size="xs" aria-hidden="true" />
						</button>
					</div>
					<div className="divide-border/40 max-h-[45dvh] divide-y overflow-y-auto">
						{timers.map((timer) => {
							const isDone = timer.status === 'done'
							const isPaused = timer.status === 'paused'
							const remaining = getRemainingSeconds(timer, now)
							const label = formatTimerLabel(timer, location.pathname)
							const isFocused = focusedTimerId === timer.id
							return (
								<div
									key={timer.id}
									ref={isFocused ? focusedRowRef : undefined}
									role={isFocused ? 'group' : undefined}
									aria-label={isFocused ? label.primary : undefined}
									tabIndex={isFocused ? -1 : undefined}
									data-testid="recipe-timer-pill"
									data-timer-status={timer.status}
									data-timer-focused={isFocused ? 'true' : undefined}
									className={cn(
										'focus-visible:ring-ring flex items-center gap-2 px-3 py-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset',
										isDone && 'bg-primary-tint',
										!isDone && isFocused && 'bg-primary-tint/50',
									)}
								>
									<Icon
										name={isDone ? 'check' : 'timer'}
										className={cn(
											'size-4 shrink-0',
											isDone ? 'text-primary' : 'text-muted-foreground',
										)}
									/>
									<div className="min-w-0 flex-1">
										<div className="flex items-baseline gap-2">
											<span
												data-testid="recipe-timer-countdown"
												className={cn(
													'text-sm font-semibold tabular-nums',
													isDone ? 'text-primary' : 'text-foreground',
												)}
											>
												{formatCountdown(remaining)}
											</span>
											{isDone ? (
												<span className="text-primary text-xs font-semibold">
													Done
												</span>
											) : isPaused ? (
												<span className="text-foreground/75 text-xs font-medium">
													Paused
												</span>
											) : null}
										</div>
										<p className="text-foreground truncate text-xs font-medium">
											{label.primary}
										</p>
										{label.secondary ? (
											timer.recipeId ? (
												<Link
													to={timerRecipeHref(timer)}
													onClick={() => setExpanded(false)}
													className="text-primary desktop:min-h-0 flex min-h-11 items-center truncate text-xs hover:underline"
												>
													{label.secondary}
												</Link>
											) : (
												<p className="text-muted-foreground truncate text-xs">
													{label.secondary}
												</p>
											)
										) : null}
									</div>

									<div className="flex shrink-0 items-center">
										{!isDone ? (
											isPaused ? (
												<button
													type="button"
													onClick={() => onResume(timer.id)}
													aria-label={`Resume ${label.primary}`}
													className="text-primary hover:bg-muted desktop:min-h-8 desktop:min-w-8 desktop:px-2 flex min-h-11 min-w-11 items-center justify-center rounded-full px-2.5 text-sm font-medium transition-colors"
												>
													Resume
												</button>
											) : (
												<button
													type="button"
													onClick={() => onPause(timer.id)}
													aria-label={`Pause ${label.primary}`}
													className="text-foreground hover:bg-muted desktop:min-h-8 desktop:min-w-8 desktop:px-2 flex min-h-11 min-w-11 items-center justify-center rounded-full px-2.5 text-sm font-medium transition-colors"
												>
													Pause
												</button>
											)
										) : null}
										{!(isPaused && timer.nativeBacked) ? (
											<button
												type="button"
												onClick={() => onAddMinute(timer.id)}
												aria-label={`Add 1 minute to ${label.primary}`}
												className="text-foreground hover:bg-muted desktop:min-h-8 desktop:min-w-8 desktop:px-2 flex min-h-11 min-w-11 items-center justify-center rounded-full px-2 text-sm font-medium tabular-nums transition-colors"
											>
												+1m
											</button>
										) : null}
										{isDone ? (
											<button
												type="button"
												onClick={() => onDismissDone(timer.id)}
												aria-label={`Stop ${label.primary}`}
												className="bg-primary-fill text-primary-foreground hover:bg-primary-fill/90 desktop:min-h-8 desktop:px-3 flex min-h-11 items-center justify-center rounded-full px-3.5 text-sm font-semibold transition-colors"
											>
												Stop
											</button>
										) : (
											<button
												type="button"
												onClick={() => onCancel(timer.id)}
												aria-label={`Stop ${label.primary}`}
												className="text-muted-foreground hover:text-foreground hover:bg-muted desktop:min-h-8 desktop:px-2 flex min-h-11 items-center justify-center rounded-full px-2.5 text-sm font-medium transition-colors"
											>
												Stop
											</button>
										)}
									</div>
								</div>
							)
						})}
					</div>
				</div>
			) : (
				<div
					data-timer-status={featured.status}
					className={cn(
						'text-foreground flex items-center gap-1 rounded-full py-0.5 pr-1 pl-1',
						featuredIsDone
							? 'border-primary/40 bg-primary-tint shadow-warm-lg border'
							: 'qm-glass',
					)}
				>
					<button
						ref={summaryButtonRef}
						type="button"
						data-testid="recipe-timer-summary"
						aria-expanded={false}
						aria-label={`Show ${timers.length === 1 ? 'timer' : `${timers.length} timers`}: ${formatCountdown(featuredRemaining)}, ${featuredLabel.primary}`}
						onClick={() => setExpanded(true)}
						className="focus-visible:ring-ring flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-full px-3 text-left text-sm focus-visible:ring-2 focus-visible:outline-none"
					>
						<Icon
							name={featuredIsDone ? 'check' : 'timer'}
							className={cn(
								'size-4 shrink-0',
								featuredIsDone ? 'text-primary' : 'text-muted-foreground',
							)}
						/>
						<span
							data-testid="recipe-timer-countdown"
							className={cn(
								'shrink-0 font-semibold tabular-nums',
								featuredIsDone ? 'text-primary' : 'text-foreground',
							)}
						>
							{formatCountdown(featuredRemaining)}
						</span>
						<span className="flex min-w-0 flex-1 flex-col">
							<span className="flex min-w-0 items-center gap-1.5">
								<span aria-hidden="true" className="text-foreground/65">
									·
								</span>
								<span className="text-foreground/75 min-w-0 truncate">
									{featuredLabel.short}
								</span>
							</span>
							{featuredLabel.secondary ? (
								<span
									data-testid="recipe-timer-summary-recipe"
									className="text-foreground/75 truncate text-xs leading-tight"
								>
									{featuredLabel.secondary}
								</span>
							) : null}
						</span>
						{extraCount > 0 ? (
							<span className="ml-auto flex shrink-0 items-center gap-1">
								<span
									data-testid="recipe-timer-count-badge"
									className="text-muted-foreground text-xs font-medium tabular-nums"
								>
									+{extraCount}
								</span>
								<Icon
									name="chevron-down"
									size="xs"
									aria-hidden="true"
									className="text-muted-foreground shrink-0 rotate-180"
								/>
							</span>
						) : null}
					</button>
					{timers.length === 1 && !featuredIsDone ? (
						<div className="flex shrink-0 items-center">
							{featuredIsPaused ? (
								<button
									type="button"
									onClick={() => onResume(featured.id)}
									aria-label={`Resume ${featuredLabel.primary}`}
									className="text-primary hover:bg-muted desktop:min-h-8 desktop:px-2 flex min-h-11 items-center justify-center rounded-full px-2.5 text-sm font-medium transition-colors"
								>
									Resume
								</button>
							) : (
								<button
									type="button"
									onClick={() => onPause(featured.id)}
									aria-label={`Pause ${featuredLabel.primary}`}
									className="text-foreground hover:bg-muted desktop:min-h-8 desktop:px-2 flex min-h-11 items-center justify-center rounded-full px-2.5 text-sm font-medium transition-colors"
								>
									Pause
								</button>
							)}
							{!(featuredIsPaused && featured.nativeBacked) ? (
								<button
									type="button"
									onClick={() => onAddMinute(featured.id)}
									aria-label={`Add 1 minute to ${featuredLabel.primary}`}
									className="text-foreground hover:bg-muted desktop:min-h-8 desktop:min-w-8 desktop:px-2 flex min-h-11 min-w-11 items-center justify-center rounded-full px-2 text-sm font-medium tabular-nums transition-colors"
								>
									+1m
								</button>
							) : null}
						</div>
					) : null}
				</div>
			)}
		</div>
	)
}
