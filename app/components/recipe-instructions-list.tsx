import { useEffect, useRef } from 'react'
import {
	InstructionWithCookingCues,
	StepTimerPills,
} from '#app/components/instruction-with-cooking-cues.tsx'
import { Icon } from '#app/components/ui/icon.tsx'
import { cn } from '#app/utils/misc.tsx'
import { type RecipeTimer } from '#app/utils/recipe-timers.ts'
import { type TimeMatch } from '#app/utils/time-detection.ts'

export function parseCssPixels(raw: string): number {
	const value = Number.parseFloat(raw.trim())
	return Number.isFinite(value) && value > 0 ? value : 0
}

/**
 * Returns the first unchecked step after `currentId` when checking a step off,
 * or `null` when unchecking or when no later unchecked step remains.
 */
export function findNextUncheckedStepId(
	instructions: ReadonlyArray<{ id: string }>,
	checkedSteps: ReadonlySet<string>,
	currentId: string,
): string | null {
	if (checkedSteps.has(currentId)) return null
	const currentIndex = instructions.findIndex((item) => item.id === currentId)
	if (currentIndex === -1) return null
	for (let idx = currentIndex + 1; idx < instructions.length; idx++) {
		const candidate = instructions[idx]!
		if (!checkedSteps.has(candidate.id)) return candidate.id
	}
	return null
}

/**
 * Scroll only when the next step is tucked under the nav bar, starts below the
 * upper/middle viewport, or overflows past the bottom edge.
 */
export function shouldScrollToNextStep({
	rectTop,
	rectBottom,
	viewportHeight,
	navBarBottom,
}: {
	rectTop: number
	rectBottom: number
	viewportHeight: number
	navBarBottom: number
}): boolean {
	if (viewportHeight <= 0) return false
	return (
		rectTop > viewportHeight * 0.55 ||
		rectTop < navBarBottom ||
		rectBottom > viewportHeight
	)
}

export function RecipeInstructionsList({
	instructions,
	checkedSteps,
	onToggleStep,
	useMetric,
	onStartTimer,
	onFocusTimer,
	isTimerActive,
	getTimerForCue,
	timerNow,
}: {
	instructions: Array<{ id: string; content: string }>
	checkedSteps: Set<string>
	onToggleStep: (id: string) => void
	useMetric?: boolean
	onStartTimer?: (match: TimeMatch, stepIndex: number) => void
	onFocusTimer?: (id: string) => void
	isTimerActive?: (match: TimeMatch, stepIndex: number) => boolean
	getTimerForCue?: (
		match: TimeMatch,
		stepIndex: number,
	) => RecipeTimer | undefined
	timerNow?: number
}) {
	const listRef = useRef<HTMLOListElement>(null)
	const scrollFrameRef = useRef<number | null>(null)
	const pendingScrollRef = useRef<{
		id: string
		nextId: string
		baselineChecked: Set<string>
	} | null>(null)
	const checkedStepsRef = useRef(checkedSteps)
	checkedStepsRef.current = checkedSteps

	useEffect(() => {
		return () => {
			if (scrollFrameRef.current !== null) {
				window.cancelAnimationFrame(scrollFrameRef.current)
				scrollFrameRef.current = null
			}
			pendingScrollRef.current = null
		}
	}, [])

	function handleToggle(id: string) {
		const pending = pendingScrollRef.current
		const isDoubleTap = pending?.id === id
		const nextId = isDoubleTap
			? null
			: findNextUncheckedStepId(instructions, checkedSteps, id)
		onToggleStep(id)
		if (scrollFrameRef.current !== null) {
			window.cancelAnimationFrame(scrollFrameRef.current)
			scrollFrameRef.current = null
		}
		if (!nextId) {
			pendingScrollRef.current = null
			return
		}
		pendingScrollRef.current = {
			id,
			nextId,
			baselineChecked: checkedSteps,
		}
		scrollFrameRef.current = window.requestAnimationFrame(() => {
			scrollFrameRef.current = null
			const intent = pendingScrollRef.current
			pendingScrollRef.current = null
			if (!intent || intent.id !== id) return
			const latestChecked = checkedStepsRef.current
			if (latestChecked !== intent.baselineChecked && !latestChecked.has(id)) {
				return
			}
			const listEl = listRef.current
			if (!listEl) return
			const nextEl = Array.from(
				listEl.querySelectorAll<HTMLElement>('[data-step-id]'),
			).find((el) => el.getAttribute('data-step-id') === intent.nextId)
			if (!nextEl) return
			const rect = nextEl.getBoundingClientRect()
			const navBarBottom = parseCssPixels(
				window
					.getComputedStyle(document.documentElement)
					.getPropertyValue('--nav-bar-bottom'),
			)
			if (
				!shouldScrollToNextStep({
					rectTop: rect.top,
					rectBottom: rect.bottom,
					viewportHeight: window.innerHeight,
					navBarBottom,
				})
			) {
				return
			}
			const prefersReducedMotion =
				typeof window.matchMedia === 'function' &&
				window.matchMedia('(prefers-reduced-motion: reduce)').matches
			const block =
				rect.height > window.innerHeight - navBarBottom ? 'start' : 'center'
			nextEl.scrollIntoView({
				behavior: prefersReducedMotion ? 'auto' : 'smooth',
				block,
			})
		})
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
			<ol ref={listRef} className="phone:space-y-0 space-y-1">
				{instructions.map((instruction, index) => {
					const isChecked = checkedSteps.has(instruction.id)
					const isNow = index === nowStepIndex
					return (
						<li
							key={instruction.id}
							data-step-id={instruction.id}
							data-current-step={isNow ? 'true' : undefined}
							className="border-border phone:grid phone:grid-cols-[2.25rem_minmax(0,1fr)] phone:gap-0 phone:py-3.5 relative flex cursor-pointer gap-3 border-b py-3 transition-colors select-none last:border-b-0 print:gap-2 print:border-b-0 print:px-0 print:py-0"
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
									isChecked
										? 'text-faint'
										: hasCheckedStep && !isNow
											? 'text-muted-foreground'
											: 'text-primary',
								)}
							>
								{isChecked ? (
									<>
										<Icon
											name="check"
											className="text-faint phone:size-6 size-5 print:hidden"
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
									/>
								</p>
								{onStartTimer ? (
									<StepTimerPills
										content={instruction.content}
										isChecked={isChecked}
										onStartTimer={(match) => onStartTimer(match, index)}
										onFocusTimer={onFocusTimer}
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
