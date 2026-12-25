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
} from '#app/utils/recipe-timers.ts'
import {
	cancelShellTimer,
	haptic,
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

export function useRecipeTimers({
	userId,
	householdId,
}: {
	userId: string
	householdId: string
}) {
	const [timers, setTimers] = useState<RecipeTimer[]>([])
	const [now, setNow] = useState(() => Date.now())
	const loadedKeyRef = useRef<string | null>(null)
	const scopeKey = `${userId}:${householdId}`

	// Load and resync against wall-clock time on mount / scope change.
	useEffect(() => {
		const currentNow = Date.now()
		const restored = loadTimers(userId, householdId, currentNow)
		loadedKeyRef.current = scopeKey
		setNow(currentNow)
		const unnotified = restored.filter(
			(t) => t.status === 'done' && !t.notified,
		)
		if (unnotified.length > 0) {
			announceDoneTimers(unnotified)
			const marked = markTimersNotified(
				restored,
				unnotified.map((t) => t.id),
			)
			setTimers(marked)
			saveTimers(userId, householdId, marked)
		} else {
			setTimers(restored)
		}
	}, [userId, householdId, scopeKey])

	// Persist whenever timers change after initial load for this scope.
	useEffect(() => {
		if (loadedKeyRef.current !== scopeKey) return
		saveTimers(userId, householdId, timers)
	}, [timers, userId, householdId, scopeKey])

	const resync = useCallback(() => {
		const currentNow = Date.now()
		setNow(currentNow)
		setTimers((prev) => {
			const { timers: next, newlyDone } = tickTimers(prev, currentNow)
			if (newlyDone.length > 0) {
				announceDoneTimers(newlyDone)
				return markTimersNotified(
					next,
					newlyDone.map((t) => t.id),
				)
			}
			return next
		})
	}, [])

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

	const start = useCallback(
		(input: {
			recipeId: string
			recipeTitle: string
			label: string
			durationSeconds: number
		}) => {
			const currentNow = Date.now()
			setNow(currentNow)
			haptic('selection')
			setTimers((prev) => {
				const { timers: next, timer } = startTimer(prev, input, currentNow)
				if (timer) {
					scheduleShellTimer({
						id: timer.id,
						title: timer.label,
						seconds: timer.durationSeconds,
					})
				}
				return next
			})
		},
		[],
	)

	const pause = useCallback((id: string) => {
		const currentNow = Date.now()
		setNow(currentNow)
		haptic('selection')
		cancelShellTimer(id)
		setTimers((prev) => pauseTimer(prev, id, currentNow))
	}, [])

	const resume = useCallback((id: string) => {
		const currentNow = Date.now()
		setNow(currentNow)
		haptic('selection')
		setTimers((prev) => {
			const next = resumeTimer(prev, id, currentNow)
			const resumed = next.find((t) => t.id === id)
			if (resumed && resumed.status === 'running') {
				scheduleShellTimer({
					id: resumed.id,
					title: resumed.label,
					seconds: getRemainingSeconds(resumed, currentNow),
				})
			}
			return next
		})
	}, [])

	const extendMinute = useCallback((id: string) => {
		const currentNow = Date.now()
		setNow(currentNow)
		haptic('selection')
		setTimers((prev) => {
			const next = addMinute(prev, id, currentNow)
			const updated = next.find((t) => t.id === id)
			if (updated && updated.status === 'running') {
				scheduleShellTimer({
					id: updated.id,
					title: updated.label,
					seconds: getRemainingSeconds(updated, currentNow),
				})
			}
			return next
		})
	}, [])

	const cancel = useCallback((id: string) => {
		haptic('light')
		cancelShellTimer(id)
		setTimers((prev) => cancelTimer(prev, id))
	}, [])

	const dismissDone = useCallback((id: string) => {
		haptic('light')
		cancelShellTimer(id)
		setTimers((prev) => dismissDoneTimer(prev, id))
	}, [])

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
	if (timers.length === 0) return null

	return (
		<div
			data-floating-timers=""
			data-testid="recipe-timer-tray"
			role="region"
			aria-label="Cooking timers"
			className={cn(
				'fixed inset-x-4 z-40 flex flex-col gap-2 md:inset-x-auto md:right-4 md:bottom-4 md:w-full md:max-w-sm print:hidden',
				ingredientsPillVisible
					? 'bottom-[calc(var(--bottom-nav-h)+1.5rem+3.25rem+var(--bottom-nav-inset))]'
					: 'bottom-[calc(var(--bottom-nav-h)+1.5rem+var(--bottom-nav-inset))]',
			)}
		>
			{timers.map((timer) => {
				const isDone = timer.status === 'done'
				const isPaused = timer.status === 'paused'
				const remaining = getRemainingSeconds(timer, now)
				return (
					<div
						key={timer.id}
						data-testid="recipe-timer-pill"
						data-timer-status={timer.status}
						role={isDone ? 'status' : undefined}
						aria-live={isDone ? 'polite' : undefined}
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
