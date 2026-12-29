/**
 * @vitest-environment jsdom
 */
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, test, vi } from 'vitest'
import { type RecipeTimer } from '#app/utils/recipe-timers.ts'
import {
	findNextUncheckedStepId,
	parseCssPixels,
	RecipeInstructionsList,
	shouldScrollToNextStep,
} from './recipe-instructions-list.tsx'

function setupDomCleanup() {
	return {
		[Symbol.dispose]() {
			vi.restoreAllMocks()
			document.documentElement.style.removeProperty('--nav-bar-bottom')
		},
	}
}

describe('findNextUncheckedStepId', () => {
	const instructions = [
		{ id: 's1', content: 'Prep onions.' },
		{ id: 's2', content: 'Sauté onions.' },
		{ id: 's3', content: 'Add broth.' },
		{ id: 's4', content: 'Simmer.' },
	]

	test('returns the immediate next unchecked step when checking a step', () => {
		expect(findNextUncheckedStepId(instructions, new Set(), 's1')).toBe('s2')
	})

	test('skips already-checked subsequent steps', () => {
		expect(findNextUncheckedStepId(instructions, new Set(['s2']), 's1')).toBe(
			's3',
		)
	})

	test('ignores earlier unchecked steps and only searches forward', () => {
		expect(findNextUncheckedStepId(instructions, new Set(['s4']), 's3')).toBe(
			null,
		)
	})

	test('returns null when unchecking an already-checked step', () => {
		expect(findNextUncheckedStepId(instructions, new Set(['s1']), 's1')).toBe(
			null,
		)
	})

	test('returns null on the last step or when all following steps are checked', () => {
		expect(findNextUncheckedStepId(instructions, new Set(), 's4')).toBe(null)
		expect(
			findNextUncheckedStepId(instructions, new Set(['s3', 's4']), 's2'),
		).toBe(null)
	})

	test('returns null when the toggled step id is missing', () => {
		expect(findNextUncheckedStepId(instructions, new Set(), 'missing')).toBe(
			null,
		)
	})
})

describe('shouldScrollToNextStep', () => {
	test('returns false when step fits comfortably in the upper/middle viewport', () => {
		expect(
			shouldScrollToNextStep({
				rectTop: 120,
				rectBottom: 220,
				viewportHeight: 800,
				navBarBottom: 64,
			}),
		).toBe(false)
	})

	test('returns false at exact comfortable viewport boundaries', () => {
		expect(
			shouldScrollToNextStep({
				rectTop: 64,
				rectBottom: 800,
				viewportHeight: 800,
				navBarBottom: 64,
			}),
		).toBe(false)
		expect(
			shouldScrollToNextStep({
				rectTop: 440,
				rectBottom: 800,
				viewportHeight: 800,
				navBarBottom: 64,
			}),
		).toBe(false)
	})

	test('returns true when step starts below 55% of viewport height', () => {
		expect(
			shouldScrollToNextStep({
				rectTop: 441,
				rectBottom: 520,
				viewportHeight: 800,
				navBarBottom: 64,
			}),
		).toBe(true)
	})

	test('returns true when step top sits under the nav bar', () => {
		expect(
			shouldScrollToNextStep({
				rectTop: 63,
				rectBottom: 180,
				viewportHeight: 800,
				navBarBottom: 64,
			}),
		).toBe(true)
	})

	test('returns true when step bottom overflows the viewport', () => {
		expect(
			shouldScrollToNextStep({
				rectTop: 300,
				rectBottom: 801,
				viewportHeight: 800,
				navBarBottom: 64,
			}),
		).toBe(true)
	})

	test('returns false when viewport height is zero or negative', () => {
		expect(
			shouldScrollToNextStep({
				rectTop: 200,
				rectBottom: 300,
				viewportHeight: 0,
				navBarBottom: 0,
			}),
		).toBe(false)
	})
})

describe('parseCssPixels', () => {
	test('parses pixel strings and rejects invalid or negative values', () => {
		expect(parseCssPixels('64px')).toBe(64)
		expect(parseCssPixels(' 72.5px ')).toBe(72.5)
		expect(parseCssPixels('0px')).toBe(0)
		expect(parseCssPixels('')).toBe(0)
		expect(parseCssPixels('auto')).toBe(0)
		expect(parseCssPixels('-12px')).toBe(0)
	})
})

describe('RecipeInstructionsList', () => {
	const steps = [
		{ id: 's1', content: 'Prep onions.' },
		{ id: 's2', content: 'Simmer for 10 minutes.' },
		{ id: 's3', content: 'Serve warm.' },
	]

	test('uses typography-driven hierarchy without a 3px left accent rail', () => {
		const { rerender } = render(
			<RecipeInstructionsList
				instructions={steps}
				checkedSteps={new Set()}
				onToggleStep={vi.fn()}
			/>,
		)
		const buttonsBefore = screen.getAllByRole('checkbox')
		expect(buttonsBefore[0]!.className).toContain('text-primary')
		expect(buttonsBefore[1]!.className).toContain('text-primary')
		expect(buttonsBefore[2]!.className).toContain('text-primary')

		rerender(
			<RecipeInstructionsList
				instructions={steps}
				checkedSteps={new Set(['s1'])}
				onToggleStep={vi.fn()}
			/>,
		)
		const listItems = screen.getAllByRole('listitem')
		expect(listItems[1]).toHaveAttribute('data-current-step', 'true')
		expect(listItems[1]!.className).not.toContain('before:w-[3px]')
		expect(listItems[1]!.className).not.toContain('before:bg-primary')

		const buttonsAfter = screen.getAllByRole('checkbox')
		// Completed check icon dims to text-faint
		expect(buttonsAfter[0]!.className).toContain('text-faint')
		expect(
			buttonsAfter[0]!.querySelector('svg')?.getAttribute('class') ?? '',
		).toContain('text-faint')
		expect(
			buttonsAfter[0]!.querySelector('svg')?.getAttribute('class') ?? '',
		).not.toContain('text-primary')
		// Active isNow step numeral is text-primary
		expect(buttonsAfter[1]!.className).toContain('text-primary')
		// Future unchecked step numeral is text-muted-foreground
		expect(buttonsAfter[2]!.className).toContain('text-muted-foreground')
	})

	test('smart auto-scrolls to next unchecked step in rAF only when needed and honors reduced motion', () => {
		using _cleanup = setupDomCleanup()
		const originalInnerHeight = window.innerHeight
		Object.defineProperty(window, 'innerHeight', {
			configurable: true,
			value: 800,
		})
		document.documentElement.style.setProperty('--nav-bar-bottom', '64px')

		const rafQueue: FrameRequestCallback[] = []
		vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
			rafQueue.push(cb)
			return rafQueue.length
		})
		vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})
		const originalScrollIntoView = HTMLElement.prototype.scrollIntoView
		const scrollIntoView = vi.fn()
		HTMLElement.prototype.scrollIntoView = scrollIntoView

		let reduceMotion = false
		vi.stubGlobal('matchMedia', (query: string) => ({
			matches: query.includes('prefers-reduced-motion') ? reduceMotion : false,
			media: query,
			onchange: null,
			addListener: vi.fn(),
			removeListener: vi.fn(),
			addEventListener: vi.fn(),
			removeEventListener: vi.fn(),
			dispatchEvent: vi.fn(),
		}))

		try {
			const rectSpy = vi
				.spyOn(HTMLElement.prototype, 'getBoundingClientRect')
				.mockImplementation(function (this: HTMLElement) {
					const stepId = this.getAttribute('data-step-id')
					if (stepId === 's2') {
						return {
							top: 600,
							bottom: 680,
							left: 0,
							right: 300,
							width: 300,
							height: 80,
							x: 0,
							y: 600,
							toJSON: () => ({}),
						}
					}
					return {
						top: 150,
						bottom: 220,
						left: 0,
						right: 300,
						width: 300,
						height: 70,
						x: 0,
						y: 150,
						toJSON: () => ({}),
					}
				})

			const onToggleStep = vi.fn()
			const { rerender } = render(
				<RecipeInstructionsList
					instructions={steps}
					checkedSteps={new Set()}
					onToggleStep={onToggleStep}
				/>,
			)

			// Checking s1 when s2 is below 55% of viewport scrolls smoothly.
			fireEvent.click(
				screen.getByRole('checkbox', { name: 'Mark step 1 done' }),
			)
			expect(onToggleStep).toHaveBeenCalledWith('s1')
			rafQueue.splice(0).forEach((cb) => cb(0))
			expect(scrollIntoView).toHaveBeenCalledWith({
				behavior: 'smooth',
				block: 'center',
			})

			// Reduced motion uses auto behavior.
			scrollIntoView.mockClear()
			reduceMotion = true
			fireEvent.click(
				screen.getByRole('checkbox', { name: 'Mark step 1 done' }),
			)
			rafQueue.splice(0).forEach((cb) => cb(0))
			expect(scrollIntoView).toHaveBeenCalledWith({
				behavior: 'auto',
				block: 'center',
			})

			// Comfortably visible next step does not scroll.
			scrollIntoView.mockClear()
			rectSpy.mockReturnValue({
				top: 200,
				bottom: 280,
				left: 0,
				right: 300,
				width: 300,
				height: 80,
				x: 0,
				y: 200,
				toJSON: () => ({}),
			})
			fireEvent.click(
				screen.getByRole('checkbox', { name: 'Mark step 1 done' }),
			)
			rafQueue.splice(0).forEach((cb) => cb(0))
			expect(scrollIntoView).not.toHaveBeenCalled()

			// Unchecking a step does not scroll.
			scrollIntoView.mockClear()
			rectSpy.mockReturnValue({
				top: 650,
				bottom: 720,
				left: 0,
				right: 300,
				width: 300,
				height: 70,
				x: 0,
				y: 650,
				toJSON: () => ({}),
			})
			rerender(
				<RecipeInstructionsList
					instructions={steps}
					checkedSteps={new Set(['s1'])}
					onToggleStep={onToggleStep}
				/>,
			)
			fireEvent.click(
				screen.getByRole('checkbox', { name: 'Mark step 1 not done' }),
			)
			rafQueue.splice(0).forEach((cb) => cb(0))
			expect(scrollIntoView).not.toHaveBeenCalled()

			// Rapid double-tap on the same step before checkedSteps commits cancels scrolling.
			scrollIntoView.mockClear()
			rerender(
				<RecipeInstructionsList
					instructions={steps}
					checkedSteps={new Set()}
					onToggleStep={onToggleStep}
				/>,
			)
			fireEvent.click(
				screen.getByRole('checkbox', { name: 'Mark step 1 done' }),
			)
			fireEvent.click(
				screen.getByRole('checkbox', { name: 'Mark step 1 done' }),
			)
			rafQueue.splice(0).forEach((cb) => cb(0))
			expect(scrollIntoView).not.toHaveBeenCalled()

			// Tall step taller than available viewport uses block: 'start' to avoid clipping top under nav bar.
			scrollIntoView.mockClear()
			rectSpy.mockImplementation(function (this: HTMLElement) {
				const stepId = this.getAttribute('data-step-id')
				if (stepId === 's2') {
					return {
						top: 600,
						bottom: 1400,
						left: 0,
						right: 300,
						width: 300,
						height: 800,
						x: 0,
						y: 600,
						toJSON: () => ({}),
					}
				}
				return {
					top: 150,
					bottom: 220,
					left: 0,
					right: 300,
					width: 300,
					height: 70,
					x: 0,
					y: 150,
					toJSON: () => ({}),
				}
			})
			fireEvent.click(
				screen.getByRole('checkbox', { name: 'Mark step 1 done' }),
			)
			rafQueue.splice(0).forEach((cb) => cb(0))
			expect(scrollIntoView).toHaveBeenCalledWith({
				behavior: 'auto',
				block: 'start',
			})
		} finally {
			HTMLElement.prototype.scrollIntoView = originalScrollIntoView
			vi.unstubAllGlobals()
			Object.defineProperty(window, 'innerHeight', {
				configurable: true,
				value: originalInnerHeight,
			})
		}
	})

	test('forwards inline running step timer tap to onFocusTimer without toggling step', () => {
		const onToggleStep = vi.fn()
		const onFocusTimer = vi.fn()
		const timer: RecipeTimer = {
			id: 't-10',
			recipeId: 'r1',
			recipeTitle: 'Soup',
			label: 'Step 2 · 10 min',
			durationSeconds: 600,
			status: 'running',
			endsAt: 100_000 + 600_000,
			remainingSeconds: 600,
			createdAt: 100_000,
		}
		render(
			<RecipeInstructionsList
				instructions={steps}
				checkedSteps={new Set()}
				onToggleStep={onToggleStep}
				onStartTimer={vi.fn()}
				getTimerForCue={(match, stepIndex) =>
					stepIndex === 1 && match.label === '10 min' ? timer : undefined
				}
				timerNow={100_000}
				onFocusTimer={onFocusTimer}
			/>,
		)
		fireEvent.click(screen.getByRole('button', { name: 'View 10 min timer' }))
		expect(onFocusTimer).toHaveBeenCalledWith('t-10')
		expect(onToggleStep).not.toHaveBeenCalled()
	})
})
