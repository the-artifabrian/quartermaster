import { InlineTemperature } from '#app/components/inline-temperature.tsx'
import { cn } from '#app/utils/misc.tsx'
import { MAX_TIMER_SECONDS } from '#app/utils/recipe-timers.ts'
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

export function InstructionWithCookingCues({
	content,
	isChecked = false,
	onStartTimer,
}: {
	content: string
	isChecked?: boolean
	onStartTimer?: (match: TimeMatch) => void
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
			if (onStartTimer && cue.match.durationSeconds <= MAX_TIMER_SECONDS) {
				parts.push(
					<button
						key={`duration-${startIndex}-${endIndex}`}
						type="button"
						data-cooking-cue="duration"
						data-testid="cooking-duration-cue"
						aria-label={`Start ${cue.match.label} timer`}
						onClick={(e) => {
							e.stopPropagation()
							onStartTimer(cue.match)
						}}
						onKeyDown={(e) => {
							if (e.key === 'Enter' || e.key === ' ') {
								e.stopPropagation()
								if (e.repeat) e.preventDefault()
							}
						}}
						className={cn(
							'focus-visible:ring-ring inline cursor-pointer rounded-sm font-semibold focus-visible:ring-2 focus-visible:outline-none print:text-inherit print:no-underline',
							isChecked
								? 'text-faint decoration-faint/60 phone:no-underline line-through'
								: 'text-primary decoration-primary/40 hover:decoration-primary underline underline-offset-2',
						)}
					>
						{cueText}
					</button>,
				)
			} else {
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
			}
		} else {
			parts.push(
				<InlineTemperature
					key={`temperature-${startIndex}-${endIndex}`}
					originalText={cue.match.originalText}
					converted={cue.match.converted}
					isChecked={isChecked}
				/>,
			)
		}

		lastIndex = endIndex
	}

	if (lastIndex < content.length) parts.push(content.slice(lastIndex))

	return <span>{parts}</span>
}
