import { InlineTemperature } from '#app/components/inline-temperature.tsx'
import { Icon } from '#app/components/ui/icon.tsx'
import { cn } from '#app/utils/misc.tsx'
import {
	formatCountdown,
	getRemainingSeconds,
	MAX_TIMER_SECONDS,
	type RecipeTimer,
} from '#app/utils/recipe-timers.ts'
import {
	detectTemperatures,
	type TemperatureMatch,
} from '#app/utils/temperature-detection.ts'
import { detectTimes, type TimeMatch } from '#app/utils/time-detection.ts'

export type CookingCueMatch =
	| { type: 'duration'; match: TimeMatch }
	| { type: 'temperature'; match: TemperatureMatch }

/**
 * Keep cue rendering deterministic if detectors ever return overlapping text.
 * The earliest match wins; matches with the same start prefer the longest span,
 * then temperature conversion over passive duration styling.
 */
export function selectNonOverlappingCookingCues(
	cues: CookingCueMatch[],
): CookingCueMatch[] {
	const sorted = [...cues].sort((a, b) => {
		const startDifference = a.match.startIndex - b.match.startIndex
		if (startDifference !== 0) return startDifference

		const lengthDifference =
			b.match.endIndex -
			b.match.startIndex -
			(a.match.endIndex - a.match.startIndex)
		if (lengthDifference !== 0) return lengthDifference

		return a.type === b.type ? 0 : a.type === 'temperature' ? -1 : 1
	})

	const selected: CookingCueMatch[] = []
	let lastIndex = 0
	for (const cue of sorted) {
		if (cue.match.startIndex < lastIndex) continue
		selected.push(cue)
		lastIndex = cue.match.endIndex
	}
	return selected
}

/**
 * Returns deduplicated startable timer cues for a step, preserving source order.
 */
export function getStepTimerCues(content: string): TimeMatch[] {
	const cues = selectNonOverlappingCookingCues([
		...detectTimes(content).map((match) => ({
			type: 'duration' as const,
			match,
		})),
		...detectTemperatures(content).map((match) => ({
			type: 'temperature' as const,
			match,
		})),
	])
	const seen = new Set<string>()
	const result: TimeMatch[] = []
	for (const cue of cues) {
		if (cue.type !== 'duration') continue
		if (cue.match.durationSeconds > MAX_TIMER_SECONDS) continue
		const key = cue.match.label.toLowerCase()
		if (seen.has(key)) continue
		seen.add(key)
		result.push(cue.match)
	}
	return result
}

export function InstructionWithCookingCues({
	content,
	isChecked = false,
	useMetric = false,
}: {
	content: string
	isChecked?: boolean
	useMetric?: boolean
}) {
	const cues = selectNonOverlappingCookingCues([
		...detectTimes(content).map((match) => ({
			type: 'duration' as const,
			match,
		})),
		...detectTemperatures(content).map((match) => ({
			type: 'temperature' as const,
			match,
		})),
	])

	if (cues.length === 0) return <>{content}</>

	const parts: React.ReactNode[] = []
	let lastIndex = 0

	for (const cue of cues) {
		const { startIndex, endIndex } = cue.match
		if (startIndex > lastIndex) parts.push(content.slice(lastIndex, startIndex))

		if (cue.type === 'duration') {
			const cueText = content.slice(startIndex, endIndex)
			parts.push(
				<span
					key={`duration-${startIndex}-${endIndex}`}
					data-cooking-cue="duration"
					data-testid="cooking-duration-cue"
					className={cn(
						'font-semibold print:text-inherit print:no-underline',
						isChecked
							? 'text-faint decoration-faint/60 phone:no-underline line-through'
							: 'text-foreground',
					)}
				>
					{cueText}
				</span>,
			)
		} else {
			parts.push(
				<InlineTemperature
					key={`temperature-${startIndex}-${endIndex}`}
					originalText={cue.match.originalText}
					converted={cue.match.converted}
					unit={cue.match.unit}
					useMetric={useMetric}
					isChecked={isChecked}
				/>,
			)
		}

		lastIndex = endIndex
	}

	if (lastIndex < content.length) parts.push(content.slice(lastIndex))

	return <span>{parts}</span>
}

/**
 * 44px-tall tactile step timer pills rendered directly beneath step prose.
 * Idle pills hide once a step is checked; active timers stay visible as a
 * compact countdown chip that taps to focus/expand `RecipeTimerTray`.
 */
export function StepTimerPills({
	content,
	isChecked = false,
	onStartTimer,
	onFocusTimer,
	isTimerActive,
	getTimerForCue,
	timerNow = 0,
}: {
	content: string
	isChecked?: boolean
	onStartTimer: (match: TimeMatch) => void
	onFocusTimer?: (id: string) => void
	isTimerActive?: (match: TimeMatch) => boolean
	getTimerForCue?: (match: TimeMatch) => RecipeTimer | undefined
	timerNow?: number
	onPauseTimer?: (id: string) => void
	onResumeTimer?: (id: string) => void
	onExtendTimer?: (id: string) => void
	onDismissTimer?: (id: string) => void
}) {
	const cues = getStepTimerCues(content)
	if (cues.length === 0) return null

	const visibleCues = cues.filter((match) => {
		const active = Boolean(getTimerForCue?.(match) ?? isTimerActive?.(match))
		return !isChecked || active
	})
	if (visibleCues.length === 0) return null

	const stopKey = (e: React.KeyboardEvent) => {
		if (e.key === 'Enter' || e.key === ' ') {
			e.stopPropagation()
			if (e.repeat) e.preventDefault()
		}
	}

	return (
		<div
			data-testid="step-timer-pills"
			className="mt-2.5 flex flex-wrap items-center gap-2 print:hidden"
			onClick={(e) => e.stopPropagation()}
		>
			{visibleCues.map((match) => {
				const timer = getTimerForCue?.(match)
				const active = Boolean(timer ?? isTimerActive?.(match))

				if (!active) {
					return (
						<button
							key={match.label.toLowerCase()}
							type="button"
							data-testid="step-timer-pill"
							aria-label={`Start ${match.label} timer`}
							onClick={(e) => {
								e.stopPropagation()
								onStartTimer(match)
							}}
							onKeyDown={stopKey}
							className="border-border bg-card text-foreground hover:bg-muted focus-visible:ring-ring inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-full border px-3.5 text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none active:scale-[0.98]"
						>
							<Icon
								name="timer"
								aria-hidden="true"
								className="text-primary size-4 shrink-0"
							/>
							<span className="tabular-nums">{match.label}</span>
						</button>
					)
				}

				if (!timer) {
					return (
						<button
							key={match.label.toLowerCase()}
							type="button"
							data-testid="step-timer-pill"
							data-timer-active="true"
							aria-pressed="true"
							aria-label={`View ${match.label} timer`}
							onClick={(e) => {
								e.stopPropagation()
								onStartTimer(match)
							}}
							onKeyDown={stopKey}
							className="border-primary/35 bg-primary-tint text-primary focus-visible:ring-ring inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-full border px-3.5 text-sm font-semibold transition-colors focus-visible:ring-2 focus-visible:outline-none"
						>
							<Icon
								name="timer"
								aria-hidden="true"
								className="size-4 shrink-0"
							/>
							<span className="tabular-nums">{match.label}</span>
						</button>
					)
				}

				const isDone = timer.status === 'done'
				const isPaused = timer.status === 'paused'
				const remaining = getRemainingSeconds(timer, timerNow)
				const viewLabel = isDone
					? `View ${match.label} timer (done)`
					: isPaused
						? `View ${match.label} timer (paused)`
						: `View ${match.label} timer`

				return (
					<button
						key={match.label.toLowerCase()}
						type="button"
						data-testid="step-timer-pill"
						data-timer-active="true"
						data-timer-status={timer.status}
						aria-pressed="true"
						aria-label={viewLabel}
						onClick={(e) => {
							e.stopPropagation()
							if (onFocusTimer) {
								onFocusTimer(timer.id)
							} else {
								onStartTimer(match)
							}
						}}
						onKeyDown={stopKey}
						className={cn(
							'focus-visible:ring-ring inline-flex min-h-11 max-w-full cursor-pointer items-center gap-1.5 rounded-full border px-3.5 text-sm transition-colors focus-visible:ring-2 focus-visible:outline-none active:scale-[0.98]',
							isDone
								? 'border-primary/50 bg-primary-tint text-primary hover:bg-muted font-semibold'
								: isPaused
									? 'border-border bg-card text-muted-foreground hover:bg-muted font-medium'
									: 'border-primary/35 bg-primary-tint text-primary hover:bg-muted font-semibold',
						)}
					>
						<Icon
							name={isDone ? 'check' : 'timer'}
							aria-hidden="true"
							className={cn(
								'size-4 shrink-0',
								isPaused && 'text-muted-foreground',
							)}
						/>
						<span className="tabular-nums">{formatCountdown(remaining)}</span>
						{isDone ? (
							<span className="text-xs font-semibold">Done</span>
						) : isPaused ? (
							<span className="text-muted-foreground text-xs font-medium">
								Paused
							</span>
						) : null}
					</button>
				)
			})}
		</div>
	)
}
