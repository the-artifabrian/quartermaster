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
	hasTimers = false,
}: {
	content: string
	isChecked?: boolean
	useMetric?: boolean
	/** When true, startable durations are underlined in bottle green in prose. */
	hasTimers?: boolean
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
			const startable =
				hasTimers && cue.match.durationSeconds <= MAX_TIMER_SECONDS
			parts.push(
				<span
					key={`duration-${startIndex}-${endIndex}`}
					data-cooking-cue="duration"
					data-testid="cooking-duration-cue"
					className={cn(
						'font-semibold print:text-inherit print:no-underline',
						isChecked
							? 'text-faint decoration-faint/60 phone:no-underline line-through'
							: startable
								? 'text-foreground decoration-primary/60 underline decoration-1 underline-offset-4'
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
 * Idle pills hide once a step is checked; active timers stay visible with live
 * countdown and inline Pause/Resume/+1m controls.
 */
export function StepTimerPills({
	content,
	isChecked = false,
	onStartTimer,
	isTimerActive,
	getTimerForCue,
	timerNow = 0,
	onPauseTimer,
	onResumeTimer,
	onExtendTimer,
	onDismissTimer,
}: {
	content: string
	isChecked?: boolean
	onStartTimer: (match: TimeMatch) => void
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
					<div
						key={match.label.toLowerCase()}
						data-testid="step-timer-pill"
						data-timer-active="true"
						data-timer-status={timer.status}
						className={cn(
							'bg-primary-tint text-primary inline-flex min-h-11 max-w-full flex-wrap items-center overflow-hidden rounded-full border transition-colors',
							isDone ? 'border-primary/50' : 'border-primary/35',
						)}
					>
						<button
							type="button"
							data-timer-active="true"
							aria-pressed="true"
							aria-label={viewLabel}
							onClick={(e) => {
								e.stopPropagation()
								onStartTimer(match)
							}}
							onKeyDown={stopKey}
							className="focus-visible:ring-ring flex min-h-11 cursor-pointer items-center gap-1 rounded-l-full pr-1.5 pl-3 text-sm font-semibold focus-visible:ring-2 focus-visible:outline-none focus-visible:ring-inset"
						>
							<Icon
								name={isDone ? 'check' : 'timer'}
								aria-hidden="true"
								className="size-4 shrink-0"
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
						{!isDone && (onPauseTimer || onResumeTimer) ? (
							isPaused ? (
								onResumeTimer ? (
									<button
										type="button"
										aria-label={`Resume ${match.label} timer`}
										onClick={(e) => {
											e.stopPropagation()
											onResumeTimer(timer.id)
										}}
										onKeyDown={stopKey}
										className="hover:bg-primary/10 focus-visible:ring-ring flex min-h-11 cursor-pointer items-center px-2 text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none focus-visible:ring-inset"
									>
										Resume
									</button>
								) : null
							) : onPauseTimer ? (
								<button
									type="button"
									aria-label={`Pause ${match.label} timer`}
									onClick={(e) => {
										e.stopPropagation()
										onPauseTimer(timer.id)
									}}
									onKeyDown={stopKey}
									className="hover:bg-primary/10 focus-visible:ring-ring flex min-h-11 cursor-pointer items-center px-2 text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none focus-visible:ring-inset"
								>
									Pause
								</button>
							) : null
						) : null}
						{!isDone && !(isPaused && timer.nativeBacked) && onExtendTimer ? (
							<button
								type="button"
								aria-label={`Add 1 minute to ${match.label} timer`}
								onClick={(e) => {
									e.stopPropagation()
									onExtendTimer(timer.id)
								}}
								onKeyDown={stopKey}
								className="hover:bg-primary/10 focus-visible:ring-ring flex min-h-11 cursor-pointer items-center pr-3 pl-1.5 text-sm font-medium tabular-nums transition-colors focus-visible:ring-2 focus-visible:outline-none focus-visible:ring-inset"
							>
								+1m
							</button>
						) : null}
						{isDone && onDismissTimer ? (
							<button
								type="button"
								aria-label={`Stop ${match.label} timer`}
								onClick={(e) => {
									e.stopPropagation()
									onDismissTimer(timer.id)
								}}
								onKeyDown={stopKey}
								className="bg-primary-fill text-primary-foreground hover:bg-primary-fill/90 focus-visible:ring-ring flex min-h-11 cursor-pointer items-center rounded-full px-3.5 text-sm font-semibold transition-colors focus-visible:ring-2 focus-visible:outline-none"
							>
								Stop
							</button>
						) : null}
					</div>
				)
			})}
		</div>
	)
}
