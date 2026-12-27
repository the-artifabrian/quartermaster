/**
 * @vitest-environment jsdom
 */
import { fireEvent, render, screen } from '@testing-library/react'
import { createRoutesStub } from 'react-router'
import { describe, expect, test } from 'vitest'
import ImportData from './import.tsx'

function renderImport(actionResponse: unknown) {
	const Stub = createRoutesStub([
		{
			path: '/settings/profile/import',
			HydrateFallback: () => null,
			Component: () => <ImportData />,
			action: () => actionResponse,
		},
	])
	return render(<Stub initialEntries={['/settings/profile/import']} />)
}

describe('ImportData post-import links and error clearing', () => {
	test('links to /recipes/menus (not /menus) and all other created sections after import', async () => {
		const validJson = JSON.stringify({
			format: 'quartermaster-full-export-v1',
			recipes: [{ title: 'Soup', ingredients: [], instructions: [] }],
		})
		renderImport({
			error: null,
			results: {
				recipes: { created: 1, skipped: 0, errored: 0 },
				menus: { created: 1, skipped: 0, errored: 0 },
				recipeMetadataValues: { created: 0, skipped: 0 },
				householdIngredients: { created: 1, skipped: 0 },
				mealPlans: { created: 0, skipped: 0, errored: 0 },
				meals: { created: 1, skipped: 0, errored: 0 },
				shoppingLists: { created: 1, skipped: 0 },
			},
		})

		const input = await screen.findByLabelText(/select export file/i)
		const file = new File([validJson], 'export.json', {
			type: 'application/json',
		})
		fireEvent.change(input, { target: { files: [file] } })

		const importButton = await screen.findByRole('button', { name: 'Import' })
		fireEvent.click(importButton)

		expect(
			(await screen.findByRole('link', { name: 'View Recipes' })).getAttribute(
				'href',
			),
		).toBe('/recipes')
		expect(
			screen.getByRole('link', { name: 'View Menus' }).getAttribute('href'),
		).toBe('/recipes/menus')
		expect(
			screen.getByRole('link', { name: 'View Plan' }).getAttribute('href'),
		).toBe('/plan')
		expect(
			screen.getByRole('link', { name: 'View Staples' }).getAttribute('href'),
		).toBe('/staples')
		expect(
			screen.getByRole('link', { name: 'View Shopping' }).getAttribute('href'),
		).toBe('/shopping')
		expect(
			screen.getByRole('link', { name: 'Done' }).getAttribute('href'),
		).toBe('/settings/profile')
	})

	test('clears a stale serverError when selecting a new invalid file', async () => {
		const validJson = JSON.stringify({
			format: 'quartermaster-full-export-v1',
			recipes: [{ title: 'Soup', ingredients: [], instructions: [] }],
		})
		renderImport({
			error: 'Server rejected previous file.',
			results: null,
		})

		const input = await screen.findByLabelText(/select export file/i)
		fireEvent.change(input, {
			target: {
				files: [
					new File([validJson], 'export.json', { type: 'application/json' }),
				],
			},
		})
		fireEvent.click(await screen.findByRole('button', { name: 'Import' }))
		expect(
			await screen.findByText('Server rejected previous file.'),
		).toBeTruthy()

		fireEvent.change(input, {
			target: {
				files: [new File(['nope'], 'notes.txt', { type: 'text/plain' })],
			},
		})

		expect(await screen.findByText('Choose a .json file')).toBeTruthy()
		expect(screen.queryByText('Server rejected previous file.')).toBeNull()
	})
})
