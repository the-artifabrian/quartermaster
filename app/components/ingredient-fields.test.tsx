/**
 * @vitest-environment jsdom
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { useState } from 'react'
import { createRoutesStub } from 'react-router'
import { expect, test } from 'vitest'
import {
	IngredientFields,
	type IngredientFieldValue,
} from './ingredient-fields.tsx'
import { TooltipProvider } from './ui/tooltip.tsx'

function Harness({ initial }: { initial: IngredientFieldValue[] }) {
	const [ingredients, setIngredients] = useState(initial)
	const [, setRevision] = useState(0)
	return (
		<>
			<button type="button" onClick={() => setRevision((value) => value + 1)}>
				Rerender
			</button>
			<IngredientFields ingredients={ingredients} onChange={setIngredients} />
			<output data-testid="state">{JSON.stringify(ingredients)}</output>
		</>
	)
}

function renderFields(initial: IngredientFieldValue[]) {
	const Stub = createRoutesStub([
		{ path: '/', Component: () => <Harness initial={initial} /> },
	])
	render(
		<TooltipProvider>
			<Stub initialEntries={['/']} />
		</TooltipProvider>,
	)
}

function getState(): IngredientFieldValue[] {
	return JSON.parse(
		screen.getByTestId('state').textContent ?? '[]',
	) as IngredientFieldValue[]
}

test('keeps an initial row mounted through unrelated parent renders', async () => {
	const user = userEvent.setup()
	renderFields([{ name: '', amount: '', unit: '', notes: '' }])
	const initialInput = screen.getByPlaceholderText('Ingredient name')

	await user.click(screen.getByRole('button', { name: 'Rerender' }))

	expect(screen.getByPlaceholderText('Ingredient name')).toBe(initialInput)
})

test('convert to heading drops fields, converting back restores them', async () => {
	const user = userEvent.setup()
	renderFields([
		{
			name: 'flour',
			amount: '1',
			unit: 'cup',
			notes: 'sifted',
			linkedRecipeId: 'r1',
			linkedRecipeTitle: 'Pie dough',
			sortKey: 'k1',
		},
		{ name: 'salt', sortKey: 'k2' },
	])

	// Expand the collapsed row, then convert it to a heading via row menu
	await user.click(screen.getByText('1 cup flour, sifted'))
	await user.click(screen.getByRole('button', { name: 'Ingredient 1 actions' }))
	await user.click(screen.getByRole('menuitem', { name: 'Make heading' }))

	let state = getState()
	expect(state[0]).toMatchObject({ name: 'flour', isHeading: true })
	expect(state[0]!.amount).toBeUndefined()
	expect(state[0]!.linkedRecipeId).toBeUndefined()

	// Converting back restores everything the heading couldn't carry
	await user.click(screen.getByRole('button', { name: 'Heading actions' }))
	await user.click(screen.getByRole('menuitem', { name: 'Make ingredient' }))

	state = getState()
	expect(state[0]).toMatchObject({
		name: 'flour',
		amount: '1',
		unit: 'cup',
		notes: 'sifted',
		linkedRecipeId: 'r1',
		linkedRecipeTitle: 'Pie dough',
		isHeading: false,
	})
})

test('headings created via Add Heading convert to empty ingredients', async () => {
	const user = userEvent.setup()
	renderFields([
		{ name: 'Sauce', isHeading: true, sortKey: 'k1' },
		{ name: 'salt', sortKey: 'k2' },
	])

	await user.click(screen.getByRole('button', { name: 'Heading actions' }))
	await user.click(screen.getByRole('menuitem', { name: 'Make ingredient' }))

	const state = getState()
	expect(state[0]).toMatchObject({ name: 'Sauce', isHeading: false })
	expect(state[0]!.amount).toBeUndefined()
})

test('tucks notes and link behind + Note / link toggle, supports Up/Down reorder, and appends on Enter', async () => {
	const user = userEvent.setup()
	renderFields([
		{ name: 'flour', amount: '200', unit: 'g', sortKey: 'k1' },
		{ name: 'sugar', amount: '50', unit: 'g', sortKey: 'k2' },
	])

	await user.click(screen.getByText('200 g flour'))
	expect(
		screen.queryByRole('textbox', { name: 'Ingredient 1 notes' }),
	).toBeNull()
	expect(screen.queryByRole('button', { name: 'Link Recipe' })).toBeNull()

	await user.click(screen.getByRole('button', { name: 'Note / link' }))
	expect(
		screen.getByRole('textbox', { name: 'Ingredient 1 notes' }),
	).toBeVisible()
	expect(screen.getByRole('button', { name: 'Link Recipe' })).toBeVisible()

	await user.click(screen.getByRole('button', { name: 'Ingredient 1 actions' }))
	expect(screen.getByRole('menuitem', { name: 'Move up' })).toHaveAttribute(
		'aria-disabled',
		'true',
	)
	await user.click(screen.getByRole('menuitem', { name: 'Move down' }))
	expect(getState().map((row) => row.name)).toEqual(['sugar', 'flour'])
	// Focus moves to the reordered row's actions trigger.
	await waitFor(() =>
		expect(
			screen.getByRole('button', { name: 'Ingredient 2 actions' }),
		).toHaveFocus(),
	)

	const nameInput = screen.getByRole('textbox', { name: 'Ingredient 2 name' })
	await user.click(nameInput)
	// IME composition and modified Enter must not append a new row.
	fireEvent.keyDown(nameInput, { key: 'Enter', isComposing: true })
	fireEvent.keyDown(nameInput, { key: 'Enter', shiftKey: true })
	expect(getState()).toHaveLength(2)

	await user.keyboard('{Enter}')
	expect(getState()).toHaveLength(3)
	expect(
		screen.getByRole('textbox', { name: 'Ingredient 3 name' }),
	).toHaveFocus()
})
