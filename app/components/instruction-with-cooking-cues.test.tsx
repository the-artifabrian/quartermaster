/**
 * @vitest-environment jsdom
 */
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, test, vi } from 'vitest'
import { type RecipeTimer } from '#app/utils/recipe-timers.ts'
import {
	InstructionWithCookingCues,
	selectNonOverlappingCookingCues,
	StepTimerPills,
	type CookingCueMatch,
} from './instruction-with-cooking-cues.tsx'

function visibleInstructionText(container: HTMLElement) {
	const copy = container.cloneNode(true) as HTMLElement
	copy
		.querySelectorAll('[role="tooltip"]')
		.forEach((tooltip) => tooltip.remove())
	return copy.textContent
}

describe('InstructionWithCookingCues', () => {
	test('keeps temperature conversion accessible by mouse hover tooltip and inline toggle on click/keyboard', () => {
		const { container } = render(
			<InstructionWithCookingCues content="Roast at 400°F." />,
		)
		const cue = screen.getByRole('button', {
			name: '400°F, converts to 205°C',
		})
		const tooltip = screen.getByRole('tooltip', { hidden: true })

		expect(cue).toHaveAttribute('tabindex', '0')
		expect(tooltip).toHaveAttribute('aria-hidden', 'true')

		// Mouse hover shows the floating tooltip (and keeps it open on click).
		fireEvent.pointerEnter(cue, { pointerType: 'mouse' })
		expect(tooltip).toHaveAttribute('aria-hidden', 'false')
		fireEvent.click(cue)
		expect(tooltip).toHaveAttribute('aria-hidden', 'false')
		fireEvent.pointerLeave(cue, { pointerType: 'mouse' })
		expect(tooltip).toHaveAttribute('aria-hidden', 'true')

		// Touch/click-only toggles an inline parenthetical (no touch tooltip popup).
		fireEvent.click(cue)
		expect(tooltip).toHaveAttribute('aria-hidden', 'true')
		expect(screen.getByTestId('inline-temperature-alt')).toHaveTextContent(
			'(205°C)',
		)
		fireEvent.click(cue)
		expect(screen.queryByTestId('inline-temperature-alt')).toBeNull()

		// Keyboard toggles inline parenthetical and Escape closes it.
		expect(fireEvent.keyDown(cue, { key: ' ' })).toBe(false)
		expect(screen.getByTestId('inline-temperature-alt')).toHaveTextContent(
			'(205°C)',
		)
		fireEvent.keyDown(cue, { key: 'Escape' })
		expect(screen.queryByTestId('inline-temperature-alt')).toBeNull()
		expect(visibleInstructionText(container)).toBe('Roast at 400°F.')
	})

	test('preserves exact original author temperature when useMetric is true (no double-rounding)', () => {
		render(
			<InstructionWithCookingCues content="Bake at 325°F." useMetric={true} />,
		)
		const cue = screen.getByRole('button', {
			name: '165°C, converts to 325°F',
		})
		expect(cue).toHaveTextContent('165°C')
		fireEvent.click(cue)
		expect(screen.getByTestId('inline-temperature-alt')).toHaveTextContent(
			'(325°F)',
		)
	})

	test('ignores temperature cue taps when step is checked', () => {
		const { container } = render(
			<InstructionWithCookingCues content="Roast at 400°F." isChecked />,
		)
		expect(screen.queryByRole('button')).toBeNull()
		expect(screen.queryByRole('tooltip', { hidden: true })).toBeNull()
		expect(container).toHaveTextContent('Roast at 400°F.')
	})

	test('renders inline duration phrases as quiet underlined spans in prose', () => {
		const { rerender } = render(
			<InstructionWithCookingCues content="Simmer for 10 minutes." />,
		)
		const passiveCue = screen.getByTestId('cooking-duration-cue')
		expect(passiveCue.tagName).toBe('SPAN')
		expect(passiveCue).toHaveTextContent('for 10 minutes')
		expect(passiveCue.className).not.toContain('decoration-primary')

		rerender(
			<InstructionWithCookingCues content="Simmer for 10 minutes." hasTimers />,
		)
		const underlinedCue = screen.getByTestId('cooking-duration-cue')
		expect(underlinedCue.tagName).toBe('SPAN')
		expect(underlinedCue.className).toContain('decoration-primary')
		expect(underlinedCue.className).toContain('underline')
	})

	test('clamps InlineTemperature tooltip using CSS translate without double-translating and recomputes on resize', () => {
		const originalInnerWidth = window.innerWidth
		Object.defineProperty(window, 'innerWidth', {
			configurable: true,
			value: 390,
		})
		const getRectSpy = vi
			.spyOn(HTMLElement.prototype, 'getBoundingClientRect')
			.mockImplementation(function (this: HTMLElement) {
				if (this.getAttribute('role') === 'tooltip') {
					const match = /calc\(-50%\s*\+\s*(-?\d+)px\)/.exec(
						this.style.translate,
					)
					const shift = match ? Number(match[1]) : 0
					return {
						left: -10 + shift,
						right: 90 + shift,
						top: 0,
						bottom: 30,
						width: 100,
						height: 30,
						x: -10 + shift,
						y: 0,
						toJSON: () => ({}),
					}
				}
				return {
					left: 0,
					right: 0,
					top: 0,
					bottom: 0,
					width: 0,
					height: 0,
					x: 0,
					y: 0,
					toJSON: () => ({}),
				}
			})

		try {
			render(<InstructionWithCookingCues content="Roast at 400°F." />)
			const cue = screen.getByRole('button', {
				name: '400°F, converts to 205°C',
			})
			const tooltip = screen.getByRole('tooltip', { hidden: true })
			expect(tooltip.className).not.toContain('-translate-x-1/2')
			expect(tooltip.style.translate).toBe('-50% 0')

			fireEvent.pointerEnter(cue, { pointerType: 'mouse' })
			expect(tooltip.style.translate).toBe('calc(-50% + 22px) 0')

			getRectSpy.mockImplementation(function (this: HTMLElement) {
				if (this.getAttribute('role') === 'tooltip') {
					const match = /calc\(-50%\s*\+\s*(-?\d+)px\)/.exec(
						this.style.translate,
					)
					const shift = match ? Number(match[1]) : 0
					return {
						left: 300 + shift,
						right: 400 + shift,
						top: 0,
						bottom: 30,
						width: 100,
						height: 30,
						x: 300 + shift,
						y: 0,
						toJSON: () => ({}),
					}
				}
				return {
					left: 0,
					right: 0,
					top: 0,
					bottom: 0,
					width: 0,
					height: 0,
					x: 0,
					y: 0,
					toJSON: () => ({}),
				}
			})
			fireEvent(window, new Event('resize'))
			expect(tooltip.style.translate).toBe('calc(-50% + -22px) 0')
		} finally {
			getRectSpy.mockRestore()
			Object.defineProperty(window, 'innerWidth', {
				configurable: true,
				value: originalInnerWidth,
			})
		}
	})
})

describe('StepTimerPills', () => {
	test('renders 44px timer pills, skips >24h durations, deduplicates repeated cues, and stops propagation', () => {
		const onStartTimer = vi.fn()
		const onParentClick = vi.fn()
		const onParentKeyDown = vi.fn()
		render(
			<div onClick={onParentClick} onKeyDown={onParentKeyDown}>
				<StepTimerPills
					content="Marinate for 48 hours, bake for 12 to 15 minutes, flip and bake for 12 minutes."
					onStartTimer={onStartTimer}
				/>
			</div>,
		)
		const pills = screen.getAllByTestId('step-timer-pill')
		expect(pills).toHaveLength(1)
		const cue = screen.getByRole('button', { name: 'Start 12 min timer' })
		expect(cue.className).toContain('min-h-11')
		expect(cue).toHaveTextContent('12 min')

		fireEvent.click(cue)
		expect(onStartTimer).toHaveBeenCalledTimes(1)
		expect(onStartTimer).toHaveBeenCalledWith(
			expect.objectContaining({ durationSeconds: 720, label: '12 min' }),
		)
		expect(onParentClick).not.toHaveBeenCalled()

		expect(fireEvent.keyDown(cue, { key: 'Enter' })).toBe(true)
		expect(onParentKeyDown).not.toHaveBeenCalled()
		expect(fireEvent.keyDown(cue, { key: 'Enter', repeat: true })).toBe(false)
	})

	test('shows live countdown with Pause and +1m for running timer and stays visible even when step is checked', () => {
		const running: RecipeTimer = {
			id: 't1',
			recipeId: 'r1',
			recipeTitle: 'Herb Roast',
			label: 'Step 1 · 10 min',
			durationSeconds: 600,
			status: 'running',
			endsAt: 100_000 + 540_000,
			remainingSeconds: 540,
			createdAt: 100_000,
		}
		const onPause = vi.fn()
		const onExtend = vi.fn()
		render(
			<StepTimerPills
				content="Simmer for 10 minutes."
				isChecked
				onStartTimer={vi.fn()}
				getTimerForCue={() => running}
				timerNow={100_000}
				onPauseTimer={onPause}
				onExtendTimer={onExtend}
			/>,
		)
		const pill = screen.getByTestId('step-timer-pill')
		expect(pill).toHaveAttribute('data-timer-active', 'true')
		expect(pill).toHaveTextContent('09:00')
		fireEvent.click(screen.getByRole('button', { name: 'Pause 10 min timer' }))
		expect(onPause).toHaveBeenCalledWith('t1')
		fireEvent.click(
			screen.getByRole('button', { name: 'Add 1 minute to 10 min timer' }),
		)
		expect(onExtend).toHaveBeenCalledWith('t1')
	})

	test('hides idle timer pills once a step is checked', () => {
		const { container } = render(
			<StepTimerPills
				content="Simmer for 10 minutes."
				isChecked
				onStartTimer={vi.fn()}
			/>,
		)
		expect(container).toBeEmptyDOMElement()
	})

	test('paused and done pills expose state in aria-label, wrap cleanly, and use 44px Stop target', () => {
		const paused: RecipeTimer = {
			id: 't-paused',
			recipeId: 'r1',
			recipeTitle: 'Roast',
			label: 'Step 1 · 1 hr',
			durationSeconds: 3600,
			status: 'paused',
			endsAt: null,
			remainingSeconds: 5025,
			createdAt: 100_000,
		}
		const { rerender } = render(
			<StepTimerPills
				content="Roast for 1 hour."
				onStartTimer={vi.fn()}
				getTimerForCue={() => paused}
				timerNow={100_000}
				onResumeTimer={vi.fn()}
				onExtendTimer={vi.fn()}
			/>,
		)
		const pausedPill = screen.getByTestId('step-timer-pill')
		expect(pausedPill.className).toContain('max-w-full')
		expect(pausedPill.className).toContain('flex-wrap')
		expect(
			screen.getByRole('button', { name: 'View 1 hr timer (paused)' }),
		).toBeVisible()

		const done: RecipeTimer = {
			...paused,
			status: 'done',
			remainingSeconds: 0,
		}
		rerender(
			<StepTimerPills
				content="Roast for 1 hour."
				onStartTimer={vi.fn()}
				getTimerForCue={() => done}
				timerNow={100_000}
				onDismissTimer={vi.fn()}
			/>,
		)
		expect(
			screen.getByRole('button', { name: 'View 1 hr timer (done)' }),
		).toBeVisible()
		expect(
			screen.getByRole('button', { name: 'Stop 1 hr timer' }).className,
		).toContain('min-h-11')
	})
})

describe('selectNonOverlappingCookingCues', () => {
	test('uses a stable earliest, longest, temperature-first overlap policy', () => {
		const cues: CookingCueMatch[] = [
			{
				type: 'duration',
				match: {
					durationSeconds: 60,
					label: '1 min',
					startIndex: 4,
					endIndex: 10,
				},
			},
			{
				type: 'temperature',
				match: {
					originalText: 'overlap',
					value: 350,
					valueHigh: null,
					unit: 'F',
					converted: '175°C',
					startIndex: 4,
					endIndex: 10,
				},
			},
			{
				type: 'duration',
				match: {
					durationSeconds: 120,
					label: '2 min',
					startIndex: 4,
					endIndex: 14,
				},
			},
			{
				type: 'temperature',
				match: {
					originalText: 'later overlap',
					value: 400,
					valueHigh: null,
					unit: 'F',
					converted: '205°C',
					startIndex: 12,
					endIndex: 18,
				},
			},
			{
				type: 'duration',
				match: {
					durationSeconds: 300,
					label: '5 min',
					startIndex: 20,
					endIndex: 25,
				},
			},
		]

		expect(selectNonOverlappingCookingCues(cues)).toEqual([cues[2], cues[4]])
	})
})
