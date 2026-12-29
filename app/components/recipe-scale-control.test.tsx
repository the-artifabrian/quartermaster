/**
 * @vitest-environment jsdom
 */
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, test, vi } from 'vitest'
import {
	hasConvertibleUnitsOrTemps,
	RecipeIngredientsControls,
	RecipeScaleControl,
} from './recipe-scale-control.tsx'

function renderIngredientsControls({
	scaleMultiplier = 1,
	yieldAmount = 12,
	yieldLabel = 'pieces',
	onScaleMultiplierChange = vi.fn(),
	useMetric = false,
}: {
	scaleMultiplier?: number
	yieldAmount?: number | null
	yieldLabel?: string | null
	onScaleMultiplierChange?: (value: number) => void
	useMetric?: boolean
} = {}) {
	return render(
		<RecipeIngredientsControls
			scaleMultiplier={scaleMultiplier}
			yieldAmount={yieldAmount}
			yieldLabel={yieldLabel}
			onScaleMultiplierChange={onScaleMultiplierChange}
			ingredientsExpanded
			onToggleIngredients={vi.fn()}
			useMetric={useMetric}
			onToggleMetric={vi.fn()}
		/>,
	)
}

test('original multiplier does not show a redundant reset', async () => {
	const user = userEvent.setup()
	renderIngredientsControls()

	await user.click(screen.getByRole('button', { name: 'Scale 1×' }))
	expect(screen.queryByRole('button', { name: 'Original 1×' })).toBeNull()
	expect(screen.queryByText(/original:/)).toBeNull()
})

test('unknown typed yield keeps only the multiplier vocabulary', async () => {
	const user = userEvent.setup()
	const onChange = vi.fn()
	renderIngredientsControls({
		scaleMultiplier: 1.5,
		yieldAmount: null,
		yieldLabel: null,
		onScaleMultiplierChange: onChange,
	})

	expect(screen.queryByText(/Makes/)).toBeNull()
	await user.click(screen.getByRole('button', { name: 'Scale 1.5×' }))
	const input = screen.getByRole('textbox', { name: 'Scale multiplier' })
	await user.clear(input)
	await user.type(input, '0,75')
	await user.tab()
	expect(onChange).toHaveBeenCalledWith(0.75)
})

test('multiplier input is bounded while typing', async () => {
	const user = userEvent.setup()
	renderIngredientsControls({ yieldAmount: null, yieldLabel: null })

	await user.click(screen.getByRole('button', { name: 'Scale 1×' }))
	const input = screen.getByRole('textbox', { name: 'Scale multiplier' })
	await user.clear(input)
	await user.type(input, '100000')
	expect(input).toHaveValue('100')
	await user.clear(input)
	await user.type(input, '1.2345')
	expect(input).toHaveValue('1.23')
})

test('invalid committed multiplier returns to the stored value', async () => {
	const user = userEvent.setup()
	const onChange = vi.fn()
	renderIngredientsControls({ onScaleMultiplierChange: onChange })

	await user.click(screen.getByRole('button', { name: 'Scale 1×' }))
	const input = screen.getByRole('textbox', { name: 'Scale multiplier' })
	await user.clear(input)
	await user.type(input, '0')
	await user.keyboard('{Enter}')
	expect(input).toHaveValue('1')
	expect(input).not.toHaveAttribute('aria-invalid')
	expect(onChange).not.toHaveBeenCalled()
})

test('step buttons provide half-batch adjustments', async () => {
	const user = userEvent.setup()
	const onChange = vi.fn()
	renderIngredientsControls({ onScaleMultiplierChange: onChange })

	await user.click(screen.getByRole('button', { name: 'Scale 1×' }))
	await user.click(
		screen.getByRole('button', { name: 'Increase Recipe scale' }),
	)
	expect(onChange).toHaveBeenCalledWith(1.5)
})

test('a scaled typed yield names its label once, beside the original', () => {
	renderIngredientsControls({
		scaleMultiplier: 2,
		yieldAmount: 4,
		yieldLabel: 'individual poolish dough balls',
	})

	expect(
		screen.getByText('Makes 8 individual poolish dough balls'),
	).toBeVisible()
	expect(screen.getByText('original: 4')).toBeVisible()
})

test('Ingredients disclosure and Metric remain direct header controls', () => {
	renderIngredientsControls({ useMetric: true })

	expect(screen.getByRole('button', { name: 'Ingredients' })).toHaveAttribute(
		'aria-expanded',
		'true',
	)
	expect(screen.getByRole('button', { name: 'Metric' })).toHaveAttribute(
		'aria-pressed',
		'true',
	)
})

test('compact Meal scaling retains comma-decimal entry', async () => {
	const user = userEvent.setup()
	const onChange = vi.fn()
	render(
		<RecipeScaleControl
			scaleMultiplier={1}
			yieldAmount={null}
			yieldLabel={null}
			onScaleMultiplierChange={onChange}
			compact
		/>,
	)

	const input = screen.getByLabelText('Scale multiplier')
	await user.clear(input)
	await user.type(input, '1,5')
	await user.tab()
	expect(onChange).toHaveBeenCalledWith(1.5)
})

// Scale's sheet saves the typed multiplier through `commitRef` when it closes;
// the field can blur right after, before the parent has taken the value.
test('a save through commitRef followed by a blur saves once', async () => {
	const user = userEvent.setup()
	const onChange = vi.fn()
	const commitRef: { current: (() => void) | null } = { current: null }
	render(
		<RecipeScaleControl
			scaleMultiplier={1}
			yieldAmount={null}
			yieldLabel={null}
			onScaleMultiplierChange={onChange}
			commitRef={commitRef}
		/>,
	)
	const input = screen.getByLabelText('Scale multiplier')
	await user.clear(input)
	await user.type(input, '2')
	act(() => commitRef.current!())
	await user.tab()
	expect(onChange).toHaveBeenCalledTimes(1)
	expect(onChange).toHaveBeenCalledWith(2)
})

test('two saves of the same typed multiplier through commitRef send it once', async () => {
	const user = userEvent.setup()
	const onChange = vi.fn()
	const commitRef: { current: (() => void) | null } = { current: null }
	render(
		<RecipeScaleControl
			scaleMultiplier={1}
			yieldAmount={null}
			yieldLabel={null}
			onScaleMultiplierChange={onChange}
			commitRef={commitRef}
		/>,
	)
	await user.clear(screen.getByLabelText('Scale multiplier'))
	await user.type(screen.getByLabelText('Scale multiplier'), '2')
	act(() => commitRef.current!())
	act(() => commitRef.current!())
	expect(onChange).toHaveBeenCalledTimes(1)
})

test('after the parent takes a multiplier, a newly typed one still saves', async () => {
	const user = userEvent.setup()
	const onChange = vi.fn()
	const commitRef: { current: (() => void) | null } = { current: null }
	const props = {
		yieldAmount: null,
		yieldLabel: null,
		onScaleMultiplierChange: onChange,
		commitRef,
	}
	const { rerender } = render(
		<RecipeScaleControl scaleMultiplier={1} {...props} />,
	)
	const input = screen.getByLabelText('Scale multiplier')
	await user.clear(input)
	await user.type(input, '2')
	act(() => commitRef.current!())
	rerender(<RecipeScaleControl scaleMultiplier={2} {...props} />)
	await user.clear(input)
	await user.type(input, '3')
	act(() => commitRef.current!())
	expect(onChange.mock.calls).toEqual([[2], [3]])
})

test('typing the sent multiplier again after editing it saves it again', async () => {
	const user = userEvent.setup()
	const onChange = vi.fn()
	const commitRef: { current: (() => void) | null } = { current: null }
	render(
		<RecipeScaleControl
			scaleMultiplier={1}
			yieldAmount={null}
			yieldLabel={null}
			onScaleMultiplierChange={onChange}
			commitRef={commitRef}
		/>,
	)
	const input = screen.getByLabelText('Scale multiplier')
	await user.clear(input)
	await user.type(input, '2')
	act(() => commitRef.current!())
	await user.clear(input)
	await user.type(input, '2')
	act(() => commitRef.current!())
	expect(onChange.mock.calls).toEqual([[2], [2]])
})

describe('hasConvertibleUnitsOrTemps', () => {
	test('returns false for empty ingredients and instructions', () => {
		expect(
			hasConvertibleUnitsOrTemps({ ingredients: [], instructions: [] }),
		).toBe(false)
	})

	test('returns false for metric-only ingredients and Celsius temps', () => {
		expect(
			hasConvertibleUnitsOrTemps({
				ingredients: [
					{ name: 'flour', amount: '200', unit: 'g' },
					{ name: 'milk', amount: '500', unit: 'ml' },
				],
				instructions: [{ content: 'Bake at 200°C for 25 minutes.' }],
			}),
		).toBe(false)
	})

	test('returns false for skipped tsp/tbsp, unitless, unknown units, and headings', () => {
		expect(
			hasConvertibleUnitsOrTemps({
				ingredients: [
					{ name: '2 cups Sauce', isHeading: true },
					{ name: 'salt', amount: '1', unit: 'tsp' },
					{ name: 'olive oil', amount: '2', unit: 'tbsp' },
					{ name: 'eggs', amount: '2', unit: null },
					{ name: 'garlic', amount: '3', unit: 'cloves' },
				],
				instructions: [{ content: 'Mix 400 pieces together.' }],
			}),
		).toBe(false)
	})

	test('returns false for unparseable or range-only imperial amounts', () => {
		expect(
			hasConvertibleUnitsOrTemps({
				ingredients: [
					{ name: 'broth', amount: '1 to 2', unit: 'cups' },
					{ name: 'flour', amount: 'some', unit: 'cups' },
				],
				instructions: [],
			}),
		).toBe(false)
	})

	test('returns true for parseable imperial volume or weight units', () => {
		expect(
			hasConvertibleUnitsOrTemps({
				ingredients: [{ name: 'flour', amount: '2', unit: 'cups' }],
				instructions: [],
			}),
		).toBe(true)
		expect(
			hasConvertibleUnitsOrTemps({
				ingredients: [{ name: 'butter', amount: '8', unit: 'oz' }],
				instructions: [],
			}),
		).toBe(true)
		expect(
			hasConvertibleUnitsOrTemps({
				ingredients: [{ name: 'beef', amount: '1', unit: 'lb' }],
				instructions: [],
			}),
		).toBe(true)
	})

	test('returns true for Fahrenheit temperatures in instructions', () => {
		expect(
			hasConvertibleUnitsOrTemps({
				ingredients: [],
				instructions: [{ content: 'Preheat oven to 400°F.' }],
			}),
		).toBe(true)
		expect(
			hasConvertibleUnitsOrTemps({
				ingredients: [],
				instructions: [{ content: 'Bake at 350F until golden.' }],
			}),
		).toBe(true)
	})
})

test('Scale and Metric render as quiet inline controls with matched idle weight and tint only when active', () => {
	const { rerender } = renderIngredientsControls({
		scaleMultiplier: 1,
		useMetric: false,
	})
	const scaleButton = screen.getByRole('button', { name: 'Scale 1×' })
	const metricButton = screen.getByRole('button', { name: 'Metric' })
	expect(scaleButton.className).toContain('text-muted-foreground')
	expect(metricButton.className).toContain('text-muted-foreground')
	expect(scaleButton.className).toContain('font-medium')
	expect(metricButton.className).toContain('font-medium')
	expect(scaleButton.className).not.toContain('bg-primary-tint')
	expect(metricButton.className).not.toContain('bg-primary-tint')

	rerender(
		<RecipeIngredientsControls
			scaleMultiplier={2}
			yieldAmount={12}
			yieldLabel="pieces"
			onScaleMultiplierChange={vi.fn()}
			ingredientsExpanded
			onToggleIngredients={vi.fn()}
			useMetric
			onToggleMetric={vi.fn()}
		/>,
	)
	expect(screen.getByRole('button', { name: 'Scale 2×' }).className).toContain(
		'bg-primary-tint',
	)
	expect(screen.getByRole('button', { name: 'Metric' }).className).toContain(
		'bg-primary-tint',
	)
})

test('Metric toggle is omitted when onToggleMetric is not provided', () => {
	render(
		<RecipeIngredientsControls
			scaleMultiplier={1}
			yieldAmount={null}
			yieldLabel={null}
			onScaleMultiplierChange={vi.fn()}
			ingredientsExpanded
			onToggleIngredients={vi.fn()}
		/>,
	)
	expect(screen.queryByRole('button', { name: 'Metric' })).toBeNull()
})

test('preset chips apply one-tap scales and live Makes preview tracks the draft multiplier', async () => {
	const user = userEvent.setup()
	const onChange = vi.fn()
	renderIngredientsControls({
		scaleMultiplier: 1,
		yieldAmount: 4,
		yieldLabel: 'servings',
		onScaleMultiplierChange: onChange,
	})

	await user.click(screen.getByRole('button', { name: 'Scale 1×' }))
	expect(screen.getByRole('button', { name: '1×' })).toHaveAttribute(
		'aria-pressed',
		'true',
	)
	expect(screen.getByTestId('scale-makes-preview')).toHaveTextContent(
		'Makes 4 servings',
	)

	await user.click(screen.getByRole('button', { name: '½×' }))
	expect(onChange).toHaveBeenCalledWith(0.5)
	await user.click(screen.getByRole('button', { name: '1½×' }))
	expect(onChange).toHaveBeenCalledWith(1.5)
	await user.click(screen.getByRole('button', { name: '2×' }))
	expect(onChange).toHaveBeenCalledWith(2)

	const input = screen.getByRole('textbox', { name: 'Scale multiplier' })
	await user.clear(input)
	await user.type(input, '3')
	expect(screen.getByTestId('scale-makes-preview')).toHaveTextContent(
		'Makes 12 servings',
	)
	await user.click(screen.getByRole('button', { name: '½×' }))
	expect(input).toHaveValue('0.5')
	expect(screen.getByTestId('scale-makes-preview')).toHaveTextContent(
		'Makes 2 servings',
	)
})
