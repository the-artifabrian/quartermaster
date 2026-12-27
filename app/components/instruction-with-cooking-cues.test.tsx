/**
 * @vitest-environment jsdom
 */
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, test, vi } from 'vitest'
import {
	InstructionWithCookingCues,
	selectNonOverlappingCookingCues,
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
	test('keeps temperature conversion accessible by pointer, touch, and keyboard', () => {
		const { container } = render(
			<InstructionWithCookingCues content="Roast at 400°F." />,
		)
		const cue = screen.getByRole('button', {
			name: '400°F, converts to 205°C',
		})
		const tooltip = screen.getByRole('tooltip', { hidden: true })

		expect(cue).toHaveAttribute('tabindex', '0')
		expect(tooltip).toHaveAttribute('aria-hidden', 'true')

		fireEvent.pointerEnter(cue, { pointerType: 'mouse' })
		expect(tooltip).toHaveAttribute('aria-hidden', 'false')
		fireEvent.click(cue)
		expect(tooltip).toHaveAttribute('aria-hidden', 'false')
		fireEvent.pointerLeave(cue, { pointerType: 'mouse' })
		expect(tooltip).toHaveAttribute('aria-hidden', 'true')

		fireEvent.click(cue)
		expect(tooltip).toHaveAttribute('aria-hidden', 'false')
		fireEvent.click(cue)
		expect(tooltip).toHaveAttribute('aria-hidden', 'true')

		fireEvent.keyDown(cue, { key: 'Escape' })
		expect(tooltip).toHaveAttribute('aria-hidden', 'true')

		expect(fireEvent.keyDown(cue, { key: ' ' })).toBe(false)
		expect(tooltip).toHaveAttribute('aria-hidden', 'false')
		expect(visibleInstructionText(container)).toBe('Roast at 400°F.')
	})

	test('renders passive duration span when onStartTimer is omitted', () => {
		render(<InstructionWithCookingCues content="Simmer for 10 minutes." />)
		const cue = screen.getByTestId('cooking-duration-cue')
		expect(cue.tagName).toBe('SPAN')
		expect(cue).toHaveTextContent('for 10 minutes')
	})

	test('renders durations over 24 hours as passive text while keeping 24h lower-bound ranges interactive', () => {
		const onStartTimer = vi.fn()
		const { rerender } = render(
			<InstructionWithCookingCues
				content="Marinate for 48 hours."
				onStartTimer={onStartTimer}
			/>,
		)
		const passiveCue = screen.getByTestId('cooking-duration-cue')
		expect(passiveCue.tagName).toBe('SPAN')
		expect(
			screen.queryByRole('button', { name: /timer/i }),
		).not.toBeInTheDocument()

		rerender(
			<InstructionWithCookingCues
				content="Cold ferment for 24 to 48 hours."
				onStartTimer={onStartTimer}
			/>,
		)
		const activeCue = screen.getByRole('button', { name: 'Start 24 hrs timer' })
		expect(activeCue.tagName).toBe('BUTTON')
		expect(activeCue).toHaveTextContent('for 24 to 48 hours')
	})

	test('renders interactive timer button that stops click and Enter/Space propagation to parent checkbox', () => {
		const onStartTimer = vi.fn()
		const onParentClick = vi.fn()
		const onParentKeyDown = vi.fn()
		render(
			<div onClick={onParentClick} onKeyDown={onParentKeyDown}>
				<InstructionWithCookingCues
					content="Bake for 12 to 15 minutes."
					onStartTimer={onStartTimer}
				/>
			</div>,
		)
		const cue = screen.getByRole('button', { name: 'Start 12 min timer' })
		expect(cue.tagName).toBe('BUTTON')
		expect(cue).toHaveAttribute('type', 'button')
		expect(cue).toHaveTextContent('for 12 to 15 minutes')

		fireEvent.click(cue)
		expect(onStartTimer).toHaveBeenCalledTimes(1)
		expect(onStartTimer).toHaveBeenCalledWith(
			expect.objectContaining({ durationSeconds: 720, label: '12 min' }),
		)
		expect(onParentClick).not.toHaveBeenCalled()

		// Keydown stops propagation to parent checkbox without directly invoking
		// onStartTimer (native <button> fires click on activation), and prevents
		// held Enter repeat from spawning duplicate timers.
		expect(fireEvent.keyDown(cue, { key: 'Enter' })).toBe(true)
		expect(onStartTimer).toHaveBeenCalledTimes(1)
		expect(onParentKeyDown).not.toHaveBeenCalled()

		expect(fireEvent.keyDown(cue, { key: 'Enter', repeat: true })).toBe(false)
		expect(onParentKeyDown).not.toHaveBeenCalled()

		expect(fireEvent.keyDown(cue, { key: ' ' })).toBe(true)
		expect(onStartTimer).toHaveBeenCalledTimes(1)
		expect(onParentKeyDown).not.toHaveBeenCalled()
	})

	test('marks already-running duration cues active with aria-pressed and data-timer-active', () => {
		const onStartTimer = vi.fn()
		render(
			<InstructionWithCookingCues
				content="Simmer for 10 minutes."
				onStartTimer={onStartTimer}
				isTimerActive={(match) => match.durationSeconds === 600}
			/>,
		)
		const cue = screen.getByTestId('cooking-duration-cue')
		expect(cue).toHaveAttribute('data-timer-active', 'true')
		expect(cue).toHaveAttribute('aria-pressed', 'true')
		expect(cue).toHaveAttribute('aria-label', 'View 10 min timer')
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
