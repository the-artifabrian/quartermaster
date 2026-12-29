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

test('AI notice is a quiet hairline strip with Edit and Undo only (no sparkles, Save to try, or AI upsell)', () => {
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

	const region = screen.getByRole('region', {
		name: 'Imported with AI. Give it a quick check.',
	})
	expect(region.className).toContain('border-y')
	expect(region.className).not.toContain('bg-muted/40')
	expect(region.innerHTML).not.toContain('sparkles')
	expect(screen.queryByRole('button', { name: /Save to try/i })).toBeNull()
	expect(screen.queryByRole('button', { name: /Suggest|Fill in/i })).toBeNull()
	expect(screen.getByRole('link', { name: 'Edit' })).toHaveAttribute(
		'href',
		'/recipes/recipe-1/edit',
	)
	expect(screen.getByRole('button', { name: 'Undo' })).toBeVisible()
})
