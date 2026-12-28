import {
	InstructionWithCookingCues,
	StepTimerPills,
} from '#app/components/instruction-with-cooking-cues.tsx'
import { Icon } from '#app/components/ui/icon.tsx'
import { cn } from '#app/utils/misc.tsx'
import { type RecipeTimer } from '#app/utils/recipe-timers.ts'
import { type TimeMatch } from '#app/utils/time-detection.ts'

export function RecipeInstructionsList({
	instructions,
	checkedSteps,
	onToggleStep,
	useMetric,
	onStartTimer,
	isTimerActive,
	getTimerForCue,
	timerNow,
	onPauseTimer,
	onResumeTimer,
	onExtendTimer,
	onDismissTimer,
}: {
	instructions: Array<{ id: string; content: string }>
	checkedSteps: Set<string>
	onToggleStep: (id: string) => void
	useMetric?: boolean
	onStartTimer?: (match: TimeMatch, stepIndex: number) => void
	isTimerActive?: (match: TimeMatch, stepIndex: number) => boolean
	getTimerForCue?: (
		match: TimeMatch,
		stepIndex: number,
	) => RecipeTimer | undefined
	timerNow?: number
	onPauseTimer?: (id: string) => void
	onResumeTimer?: (id: string) => void
	onExtendTimer?: (id: string) => void
	onDismissTimer?: (id: string) => void
}) {
	function handleToggle(id: string) {
		onToggleStep(id)
	}

	const hasCheckedStep = instructions.some((item) => checkedSteps.has(item.id))
	const nowStepIndex = hasCheckedStep
		? instructions.findIndex((item) => !checkedSteps.has(item.id))
		: -1

	return (
		<div>
			<h2 className="phone:mb-1.5 text-recipe-section mb-4 font-serif">
				Instructions
			</h2>
			<ol className="phone:space-y-0 space-y-1">
				{instructions.map((instruction, index) => {
					const isChecked = checkedSteps.has(instruction.id)
					const isNow = index === nowStepIndex
					return (
						<li
							key={instruction.id}
							data-step-id={instruction.id}
							data-current-step={isNow ? 'true' : undefined}
							className={cn(
								'border-border relative flex cursor-pointer gap-3 border-b py-3 transition-colors select-none last:border-b-0 print:gap-2 print:border-b-0 print:px-0 print:py-0',
								// A phone sets the numeral large in its own column, as wide as
								// an ingredient's circle and its gap, so the texts line up.
								'phone:grid phone:grid-cols-[2.25rem_minmax(0,1fr)] phone:gap-0 phone:py-3.5',
								// Quiet "Now" indicator: crisp 3px bottle-green left rail on the
								// first unchecked step once the cook has started checking steps.
								isNow &&
									'before:bg-primary before:pointer-events-none before:absolute before:inset-y-3 before:-left-3 before:w-[3px] before:rounded-full print:before:hidden',
							)}
							onClick={(e) => {
								const target = e.target as Element | null
								if (target?.closest('button, a, [role="button"]')) return
								handleToggle(instruction.id)
							}}
						>
							{/* Keep role="checkbox" on the step-number button instead of the
							    <li> so nested interactive timer/temperature buttons are never
							    flattened by ARIA childrenPresentational. */}
							<button
								type="button"
								role="checkbox"
								aria-checked={isChecked}
								aria-current={isNow ? 'step' : undefined}
								aria-label={
									isChecked
										? `Mark step ${index + 1} not done`
										: `Mark step ${index + 1} done`
								}
								data-step-number=""
								onClick={() => handleToggle(instruction.id)}
								className={cn(
									// The width of an ingredient's checkbox, so steps and ingredients
									// share their columns.
									'flex h-8 w-6 shrink-0 cursor-pointer items-center justify-center rounded-sm font-serif text-xl leading-none transition-colors print:size-5 print:text-sm',
									// As tall as the text's first line, the numeral and the check
									// centred on it.
									'text-step-number phone:h-[1.7rem] phone:w-auto phone:justify-start font-normal',
									'focus-visible:ring-primary/50 focus-visible:ring-2 focus-visible:outline-none',
									isChecked ? 'text-faint' : 'text-primary',
								)}
							>
								{isChecked ? (
									<>
										<Icon
											name="check"
											className="text-primary phone:size-6 size-5 print:hidden"
										/>
										<span className="hidden print:inline">{index + 1}</span>
									</>
								) : (
									index + 1
								)}
							</button>
							<div className="min-w-0 flex-1">
								<p
									data-step-text=""
									className={cn(
										// The size's own line height: `leading-*` below would win over it.
										'text-step phone:pt-0 leading-(--text-step--line-height)',
										'pt-0.5 text-pretty transition-colors print:pt-0 print:text-sm print:leading-[1.5]',
										isChecked &&
											'text-faint decoration-faint/60 phone:no-underline line-through',
									)}
								>
									<InstructionWithCookingCues
										content={instruction.content}
										isChecked={isChecked}
										useMetric={useMetric}
										hasTimers={Boolean(onStartTimer)}
									/>
								</p>
								{onStartTimer ? (
									<StepTimerPills
										content={instruction.content}
										isChecked={isChecked}
										onStartTimer={(match) => onStartTimer(match, index)}
										isTimerActive={
											isTimerActive
												? (match) => isTimerActive(match, index)
												: undefined
										}
										getTimerForCue={
											getTimerForCue
												? (match) => getTimerForCue(match, index)
												: undefined
										}
										timerNow={timerNow}
										onPauseTimer={onPauseTimer}
										onResumeTimer={onResumeTimer}
										onExtendTimer={onExtendTimer}
										onDismissTimer={onDismissTimer}
									/>
								) : null}
							</div>
						</li>
					)
				})}
			</ol>
		</div>
	)
}
