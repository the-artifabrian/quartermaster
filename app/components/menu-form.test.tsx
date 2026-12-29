/**
 * @vitest-environment jsdom
 */
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createRoutesStub } from 'react-router'
import { expect, test } from 'vitest'
import { MenuForm } from './menu-form.tsx'

test('Menu editing uses multipliers for every Recipe and keeps yield explanatory', async () => {
	const user = userEvent.setup()
	const recipes = [
		{
			id: 'known',
			title: 'Pepper parcels',
			totalTime: null,
			yieldAmount: 12,
			yieldLabel: 'pieces',
			isFavorite: false,
			image: null,
		},
		{
			id: 'unknown',
			title: 'Family stew',
			totalTime: null,
			yieldAmount: null,
			yieldLabel: null,
			isFavorite: false,
			image: null,
		},
	]
	const Stub = createRoutesStub([
		{
			path: '/',
			Component: () => (
				<MenuForm
					menu={{ id: 'menu', title: 'Canonical Dinner' }}
					builder={{
						recipes,
						sections: [
							{
								id: 'section',
								name: null,
								items: [
									{
										id: 'known-item',
										kind: 'recipe',
										recipeId: 'known',
										recipeTitle: 'Pepper parcels',
										scaleMultiplier: 1.5,
										note: null,
									},
									{
										id: 'unknown-item',
										kind: 'recipe',
										recipeId: 'unknown',
										recipeTitle: 'Family stew',
										scaleMultiplier: 2.5,
										note: null,
									},
								],
							},
						],
					}}
				/>
			),
		},
	])
	render(<Stub />)

	const knownMultiplier = screen.getByRole('textbox', {
		name: 'Scale multiplier for Pepper parcels',
	})
	expect(knownMultiplier).toHaveValue('1.5')
	expect(screen.getByText('Makes 18 pieces')).toBeInTheDocument()
	expect(
		screen.getByRole('textbox', {
			name: 'Scale multiplier for Family stew',
		}),
	).toHaveValue('2.5')
	expect(screen.queryByLabelText(/Target pieces/)).not.toBeInTheDocument()
	expect(
		screen.queryByText(/servings/i, { selector: 'label, span' }),
	).not.toBeInTheDocument()

	await user.clear(knownMultiplier)
	await user.type(knownMultiplier, '2')
	await user.tab()
	expect(screen.getByText('Makes 24 pieces')).toBeInTheDocument()

	// Optional dish notes start tucked behind + Note until tapped.
	expect(
		screen.queryByRole('textbox', { name: 'Note for Pepper parcels' }),
	).toBeNull()
	await user.click(screen.getAllByRole('button', { name: 'Note' })[0]!)
	expect(
		screen.getByRole('textbox', { name: 'Note for Pepper parcels' }),
	).toBeVisible()
})

test('Menu row actions tuck move, cross-section move, and remove into the trailing menu', async () => {
	const user = userEvent.setup()
	const recipes = [
		{
			id: 'r1',
			title: 'Salad',
			totalTime: null,
			yieldAmount: null,
			yieldLabel: null,
			isFavorite: false,
			image: null,
		},
	]
	const Stub = createRoutesStub([
		{
			path: '/',
			Component: () => (
				<MenuForm
					menu={{ id: 'menu', title: 'Supper' }}
					builder={{
						recipes,
						sections: [
							{
								id: 's1',
								name: 'Mains',
								items: [
									{
										id: 'i1',
										kind: 'recipe',
										recipeId: 'r1',
										recipeTitle: 'Salad',
										scaleMultiplier: 1,
										note: null,
									},
									{
										id: 'i2',
										kind: 'note',
										text: 'Lemon water',
										shoppingLines: [],
									},
								],
							},
							{ id: 's2', name: 'Dessert', items: [] },
						],
					}}
				/>
			),
		},
	])
	render(<Stub />)

	await user.click(screen.getByRole('button', { name: 'Salad actions' }))
	expect(screen.getByRole('menuitem', { name: 'Move up' })).toHaveAttribute(
		'aria-disabled',
		'true',
	)
	expect(screen.getByRole('menuitem', { name: 'Move down' })).toBeVisible()
	expect(screen.getByRole('menuitem', { name: 'Dessert' })).toBeVisible()
	expect(screen.getByRole('menuitem', { name: 'Remove' })).toBeVisible()
})
