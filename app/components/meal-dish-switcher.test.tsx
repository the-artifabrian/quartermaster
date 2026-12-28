/**
 * @vitest-environment jsdom
 */
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createRoutesStub } from 'react-router'
import { describe, expect, test, vi } from 'vitest'
import { useMealItemCooked } from './meal-dish-switcher.tsx'

const item = {
	id: 'mi-1',
	recipeId: 'r-1',
	recipeTitle: 'Braised Lentils',
	scaleMultiplier: 1,
	cooked: false,
}

describe('useMealItemCooked', () => {
	test('calls onMarkedCooked only after server confirms cooked=true', async () => {
		const user = userEvent.setup()
		const onMarkedCooked = vi.fn()
		let resolveAction!: (value: { status: string; cooked: boolean }) => void

		const Stub = createRoutesStub([
			{
				path: '/',
				Component: () => {
					const mealCooked = useMealItemCooked(item, { onMarkedCooked })
					return (
						<button type="button" onClick={mealCooked.toggleCooked}>
							{mealCooked.cooked ? 'Cooked' : 'Mark cooked'}
						</button>
					)
				},
			},
			{
				path: '/plan',
				action: async () =>
					new Promise<{ status: string; cooked: boolean }>((resolve) => {
						resolveAction = resolve
					}),
			},
		])

		render(<Stub initialEntries={['/']} />)
		await user.click(screen.getByRole('button', { name: 'Mark cooked' }))
		// Optimistic label updates immediately, but local checks must NOT clear yet.
		expect(onMarkedCooked).not.toHaveBeenCalled()

		resolveAction({ status: 'success', cooked: true })
		await waitFor(() => {
			expect(onMarkedCooked).toHaveBeenCalledTimes(1)
		})
	})

	test('does not call onMarkedCooked when server action fails', async () => {
		const user = userEvent.setup()
		const onMarkedCooked = vi.fn()

		const Stub = createRoutesStub([
			{
				path: '/',
				Component: () => {
					const mealCooked = useMealItemCooked(item, { onMarkedCooked })
					return (
						<button type="button" onClick={mealCooked.toggleCooked}>
							{mealCooked.cooked ? 'Cooked' : 'Mark cooked'}
						</button>
					)
				},
			},
			{
				path: '/plan',
				action: async () => ({ status: 'error' }),
			},
		])

		render(<Stub initialEntries={['/']} />)
		await user.click(screen.getByRole('button', { name: 'Mark cooked' }))
		await waitFor(() => {
			expect(screen.getByRole('button', { name: 'Mark cooked' })).toBeVisible()
		})
		expect(onMarkedCooked).not.toHaveBeenCalled()
	})
})
