/**
 * @vitest-environment jsdom
 */
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createRoutesStub } from 'react-router'
import { expect, test, vi } from 'vitest'
import { ImportedRecipeNotice } from './imported-recipe-notice.tsx'

test('AI import renders quick-check heading with Edit and Undo actions only', () => {
	const Stub = createRoutesStub([
		{
			path: '/recipes/:recipeId',
			Component: () => (
				<ImportedRecipeNotice
					recipeId="recipe-1"
					from="url"
					usedAi
					sourceUrl="https://example.com/pasta"
					shortened={[]}
					missingIngredients={false}
					missingInstructions={false}
					sameTitle={null}
					onDismiss={vi.fn()}
				/>
			),
		},
	])
	render(<Stub initialEntries={['/recipes/recipe-1']} />)

	expect(
		screen.getByRole('region', {
			name: 'Imported with AI. Give it a quick check.',
		}),
	).toBeVisible()
	expect(screen.getByText('From example.com')).toBeVisible()
	expect(screen.getByRole('link', { name: 'Edit' })).toHaveAttribute(
		'href',
		'/recipes/recipe-1/edit',
	)
	expect(screen.getByRole('button', { name: 'Undo' })).toBeVisible()
	expect(screen.queryByRole('link', { name: 'Import another' })).toBeNull()
})

test('non-AI import renders saved heading alongside missing, shortened, and same-title details', async () => {
	const user = userEvent.setup()
	const onDismiss = vi.fn()
	const Stub = createRoutesStub([
		{
			path: '/recipes/:recipeId',
			Component: () => (
				<ImportedRecipeNotice
					recipeId="recipe-1"
					from="text"
					sourceUrl={null}
					shortened={['title']}
					missingIngredients={false}
					missingInstructions
					sameTitle={{ id: 'older-1', title: 'Lemon Soup' }}
					onDismiss={onDismiss}
				/>
			),
		},
	])
	render(<Stub initialEntries={['/recipes/recipe-1']} />)

	expect(
		screen.getByRole('region', { name: 'Saved to your Recipes' }),
	).toBeVisible()
	expect(
		screen.getByText('We couldn’t find the instructions. Add them with Edit.'),
	).toBeVisible()
	expect(screen.getByText('We shortened the title to fit.')).toBeVisible()
	expect(screen.getByRole('link', { name: 'Open it' })).toHaveAttribute(
		'href',
		'/recipes/older-1',
	)
	expect(screen.queryByRole('link', { name: 'Import another' })).toBeNull()

	await user.click(screen.getByRole('button', { name: 'Dismiss' }))
	expect(onDismiss).toHaveBeenCalledOnce()
})

test('Undo submits delete immediately without a confirmation dialog', async () => {
	const user = userEvent.setup()
	let submitted: Record<string, FormDataEntryValue> | null = null
	const Stub = createRoutesStub([
		{
			path: '/recipes/:recipeId',
			Component: () => (
				<ImportedRecipeNotice
					recipeId="recipe-1"
					from="images"
					usedAi
					sourceUrl={null}
					shortened={[]}
					missingIngredients={false}
					missingInstructions={false}
					sameTitle={null}
					onDismiss={vi.fn()}
				/>
			),
		},
		{
			path: '/recipes/:recipeId/edit',
			action: async ({ request }) => {
				submitted = Object.fromEntries(await request.formData())
				return null
			},
			Component: () => <div>Edit route</div>,
		},
	])
	render(<Stub initialEntries={['/recipes/recipe-1']} />)

	await user.click(screen.getByRole('button', { name: 'Undo' }))
	expect(screen.queryByRole('dialog')).toBeNull()
	await waitFor(() =>
		expect(submitted).toEqual({ intent: 'delete', undo: 'import' }),
	)
})

test('notice lets you toggle To try off and suggest missing times and description', async () => {
	const user = userEvent.setup()
	let toggled: Record<string, FormDataEntryValue> | null = null
	let enhanced: Record<string, FormDataEntryValue> | null = null
	const Stub = createRoutesStub([
		{
			path: '/recipes/:recipeId',
			action: async ({ request }) => {
				toggled = Object.fromEntries(await request.formData())
				return null
			},
			Component: () => (
				<ImportedRecipeNotice
					recipeId="recipe-1"
					from="url"
					usedAi
					sourceUrl="https://example.com/pasta"
					shortened={[]}
					missingIngredients={false}
					missingInstructions={false}
					sameTitle={null}
					toTry
					description={null}
					activeTime={null}
					totalTime={null}
					onDismiss={vi.fn()}
				/>
			),
		},
		{
			path: '/resources/enhance-recipe',
			action: async ({ request }) => {
				enhanced = Object.fromEntries(await request.formData())
				return { error: null, suggestions: null }
			},
		},
	])
	render(<Stub initialEntries={['/recipes/recipe-1']} />)

	await user.click(screen.getByRole('button', { name: 'Saved to try' }))
	await waitFor(() =>
		expect(toggled).toEqual({ intent: 'toggleToTry', toTry: 'false' }),
	)

	await user.click(
		screen.getByRole('button', { name: 'Suggest times & description' }),
	)
	await waitFor(() => expect(enhanced).toEqual({ recipeId: 'recipe-1' }))
})
