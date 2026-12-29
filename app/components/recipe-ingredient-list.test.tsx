/**
 * @vitest-environment jsdom
 */
import { render, screen } from '@testing-library/react'
import { createRoutesStub } from 'react-router'
import { expect, test, vi } from 'vitest'
import { IngredientList } from './recipe-ingredient-list.tsx'
import { TooltipProvider } from './ui/tooltip.tsx'

const ingredients = [
	{
		id: 'rhubarb',
		name: 'rhubarb',
		amount: '500',
		unit: 'g',
		notes: null,
		isHeading: false,
	},
	{
		id: 'sugar',
		name: 'sugar',
		amount: '200',
		unit: 'g',
		notes: 'optional',
		isHeading: false,
	},
]

function renderList(props: { canAddToShopping?: boolean } = {}) {
	const Stub = createRoutesStub([
		{
			path: '/',
			Component: () => (
				<IngredientList
					ingredients={ingredients}
					checkedIngredients={new Set(['sugar'])}
					onToggle={vi.fn()}
					ratio={1}
					recipeId="tart"
					{...props}
				/>
			),
		},
	])
	render(
		<TooltipProvider>
			<Stub />
		</TooltipProvider>,
	)
}

test('every unchecked ingredient offers Shopping, and nothing claims availability', () => {
	renderList()

	// No have/missing reading of the household's Staples.
	expect(screen.queryByText(/You have/)).not.toBeInTheDocument()
	expect(
		screen.queryByRole('button', { name: 'Usually on hand' }),
	).not.toBeInTheDocument()
	expect(
		screen.getAllByRole('button', { name: 'Add to Shopping' }),
	).toHaveLength(1)
	expect(screen.getByRole('checkbox', { name: '500 g rhubarb' })).toBeVisible()
	expect(
		screen.getByRole('checkbox', { name: '200 g sugar, optional' }),
	).toBeVisible()
	const checkedRow = screen.getByRole('checkbox', {
		name: '200 g sugar, optional',
	})
	expect(checkedRow.querySelectorAll('[data-ingredient-check]')).toHaveLength(1)
	expect(
		checkedRow.querySelector('[data-ingredient-text]')?.className,
	).not.toContain('line-through')
	expect(
		checkedRow.querySelector('[data-ingredient-text]')?.className,
	).toContain('text-faint')
})

test('the anonymous share page offers no Shopping action', () => {
	renderList({ canAddToShopping: false })

	expect(
		screen.queryByRole('button', { name: 'Add to Shopping' }),
	).not.toBeInTheDocument()
	expect(screen.getByRole('checkbox', { name: '500 g rhubarb' })).toBeVisible()
})

test('each row reads as one run of text, and its accessible name includes amount and unit', () => {
	const Stub = createRoutesStub([
		{
			path: '/',
			Component: () => (
				<IngredientList
					ingredients={[
						...ingredients,
						{
							id: 'salt',
							name: 'salt',
							amount: null,
							unit: null,
							notes: 'to taste',
							isHeading: false,
						},
						{
							id: 'eggs',
							name: 'egg',
							amount: '1',
							unit: null,
							notes: null,
							isHeading: false,
						},
					]}
					checkedIngredients={new Set()}
					onToggle={vi.fn()}
					ratio={2}
					recipeId="tart"
				/>
			),
		},
	])
	render(
		<TooltipProvider>
			<Stub />
		</TooltipProvider>,
	)

	const rows = screen.getAllByRole('checkbox')
	// What a print or a text selection reads: one run of text.
	expect(rows.map((row) => row.textContent)).toEqual([
		'1000 g rhubarb',
		'400 g sugar, optional',
		'salt, to taste',
		'2 eggs',
	])
	expect(rows.map((row) => row.getAttribute('aria-label'))).toEqual([
		null,
		null,
		null,
		null,
	])
	expect(rows[0]).toHaveAccessibleName('1000 g rhubarb')
	expect(rows[1]).toHaveAccessibleName('400 g sugar, optional')
	expect(rows[2]).toHaveAccessibleName('salt, to taste')
	expect(rows[3]).toHaveAccessibleName('2 eggs')
})
