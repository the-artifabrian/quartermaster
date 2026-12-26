import { useCallback, useEffect, useRef, useState } from 'react'
import { Icon } from '#app/components/ui/icon.tsx'
import { cn } from '#app/utils/misc.tsx'
import {
	addMinute,
	cancelTimer,
	dismissDoneTimer,
	formatCountdown,
	getRemainingSeconds,
	loadTimers,
	markTimersNotified,
	pauseTimer,
	type RecipeTimer,
	resumeTimer,
	saveTimers,
	startTimer,
	tickTimers,
	timerStorageKey,
} from '#app/utils/recipe-timers.ts'
import {
	cancelShellTimer,
	haptic,
	hasNativeSystemTimers,
	listenForShellTimerResult,
	scheduleShellTimer,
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
	if (done.length === 0) return
	playTimerChime()
	haptic('success')
	for (const timer of done) {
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

export function useRecipeTimers({
	userId,
	householdId,
	onNativeTimerScheduled,
}: {
	userId: string
	householdId: string
	onNativeTimerScheduled?: (input: StartRecipeTimerInput) => void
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
	const pendingNativeTimersRef = useRef<Map<string, StartRecipeTimerInput>>(
		new Map(),
	)
	const onNativeTimerScheduledRef = useRef(onNativeTimerScheduled)
	onNativeTimerScheduledRef.current = onNativeTimerScheduled

	// Never expose timers from a previous user/household during render while
	// the restore effect for the new scope has not run yet.
	const timers = state.scopeKey === scopeKey ? state.timers : []

	const readCurrent = useCallback(() => {
		return timersRef.current.scopeKey === scopeRef.current.scopeKey
			? timersRef.current.timers
			: []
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

	// Restore and resync against wall-clock time on mount / scope change.
	// Only write back if an unnotified done timer had to be marked notified;
	// never overwrite localStorage with stale or empty pre-restore state.
	useEffect(() => {
		pendingNativeTimersRef.current.clear()
		const currentNow = Date.now()
		const restored = loadTimers(userId, householdId, currentNow)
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
					title: timer.label,
					seconds: timer.durationSeconds,
				})
			}
		},
		[readCurrent, commit],
	)

	// Listen for native AlarmKit schedule outcomes on iOS 26+.
	useEffect(() => {
		return listenForShellTimerResult(({ id, status }) => {
			const pending = pendingNativeTimersRef.current.get(id)
			if (!pending) return
			pendingNativeTimersRef.current.delete(id)
			if (status === 'scheduled') {
				haptic('success')
				onNativeTimerScheduledRef.current?.(pending)
			} else {
				// Fall back to the in-app web timer without re-posting schedule.
				startWebTimer(pending, { id, postToShell: false })
			}
		})
	}, [startWebTimer])

	const start = useCallback(
		(input: StartRecipeTimerInput) => {
			if (hasNativeSystemTimers()) {
				const id = createNativeTimerId()
				pendingNativeTimersRef.current.set(id, input)
				const posted = scheduleShellTimer({
					id,
					title: input.label,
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
			if (!hasNativeSystemTimers()) {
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
			if (!hasNativeSystemTimers() && resumed && resumed.status === 'running') {
				scheduleShellTimer({
					id: resumed.id,
					title: resumed.label,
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
			if (!hasNativeSystemTimers() && updated && updated.status === 'running') {
				scheduleShellTimer({
					id: updated.id,
					title: updated.label,
					seconds: getRemainingSeconds(updated, currentNow),
				})
			}
		},
		[readCurrent, commit],
	)

	const cancel = useCallback(
		(id: string) => {
			const current = readCurrent()
			const next = cancelTimer(current, id)
			if (next === current) return
			commit(next, { persist: true })
			haptic('light')
			if (!hasNativeSystemTimers()) {
				cancelShellTimer(id)
			}
		},
		[readCurrent, commit],
	)

	const dismissDone = useCallback(
		(id: string) => {
			const current = readCurrent()
			const next = dismissDoneTimer(current, id)
			if (next === current) return
			commit(next, { persist: true })
			haptic('light')
			if (!hasNativeSystemTimers()) {
				cancelShellTimer(id)
			}
		},
		[readCurrent, commit],
	)

	return {
		timers,
		now,
		start,
		pause,
		resume,
		extendMinute,
		cancel,
		dismissDone,
	}
}

export function RecipeTimerTray({
	timers,
	now,
	ingredientsPillVisible = false,
	onPause,
	onResume,
	onAddMinute,
	onCancel,
	onDismissDone,
}: {
	timers: RecipeTimer[]
	now: number
	ingredientsPillVisible?: boolean
	onPause: (id: string) => void
	onResume: (id: string) => void
	onAddMinute: (id: string) => void
	onCancel: (id: string) => void
	onDismissDone: (id: string) => void
}) {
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
				newlyFinished.map((t) => `${t.label} done`).join('. '),
			)
		}
	}, [timers])

	if (timers.length === 0) return null

	return (
		<div
			data-floating-timers=""
			data-testid="recipe-timer-tray"
			role="region"
			aria-label="Cooking timers"
			className={cn(
				'fixed inset-x-3 z-40 flex max-h-[45dvh] flex-col gap-2 overflow-y-auto p-1 md:inset-x-auto md:right-3 md:bottom-3 md:w-full md:max-w-sm print:hidden',
				ingredientsPillVisible
					? 'bottom-[calc(var(--bottom-nav-h)+1.5rem+3.25rem+var(--bottom-nav-inset))]'
					: 'bottom-[calc(var(--bottom-nav-h)+1.5rem+var(--bottom-nav-inset))]',
			)}
		>
			<div role="status" aria-live="polite" className="sr-only">
				{liveAnnouncement}
			</div>
			{timers.map((timer) => {
				const isDone = timer.status === 'done'
				const isPaused = timer.status === 'paused'
				const remaining = getRemainingSeconds(timer, now)
				return (
					<div
						key={timer.id}
						data-testid="recipe-timer-pill"
						data-timer-status={timer.status}
						className={cn(
							'bg-card text-foreground shadow-warm-lg flex items-center gap-2 rounded-2xl border px-3 py-1.5',
							isDone ? 'border-primary/40 bg-primary-tint' : 'border-border/60',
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
									<span className="text-muted-foreground text-xs font-medium">
										Paused
									</span>
								) : null}
							</div>
							<p className="text-muted-foreground truncate text-xs">
								{timer.label}
							</p>
						</div>

						<div className="flex shrink-0 items-center">
							{!isDone ? (
								isPaused ? (
									<button
										type="button"
										onClick={() => onResume(timer.id)}
										aria-label={`Resume ${timer.label}`}
										className="text-primary hover:bg-muted desktop:min-h-8 desktop:min-w-8 desktop:px-2 flex min-h-11 min-w-11 items-center justify-center rounded-full px-2.5 text-sm font-medium transition-colors"
									>
										Resume
									</button>
								) : (
									<button
										type="button"
										onClick={() => onPause(timer.id)}
										aria-label={`Pause ${timer.label}`}
										className="text-foreground hover:bg-muted desktop:min-h-8 desktop:min-w-8 desktop:px-2 flex min-h-11 min-w-11 items-center justify-center rounded-full px-2.5 text-sm font-medium transition-colors"
									>
										Pause
									</button>
								)
							) : null}
							<button
								type="button"
								onClick={() => onAddMinute(timer.id)}
								aria-label={`Add 1 minute to ${timer.label}`}
								className="text-foreground hover:bg-muted desktop:min-h-8 desktop:min-w-8 desktop:px-2 flex min-h-11 min-w-11 items-center justify-center rounded-full px-2 text-sm font-medium tabular-nums transition-colors"
							>
								+1m
							</button>
							<button
								type="button"
								onClick={() =>
									isDone ? onDismissDone(timer.id) : onCancel(timer.id)
								}
								aria-label={
									isDone ? `Dismiss ${timer.label}` : `Cancel ${timer.label}`
								}
								className="text-muted-foreground hover:text-foreground hover:bg-muted desktop:size-8 flex size-11 items-center justify-center rounded-full transition-colors"
							>
								<Icon name="cross-1" className="size-4" />
							</button>
						</div>
					</div>
				)
			})}
		</div>
	)
}
