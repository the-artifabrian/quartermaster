/**
 * @vitest-environment jsdom
 */
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createRoutesStub } from 'react-router'
import { describe, expect, test, vi } from 'vitest'
import { MealDishSwitcher, useMealItemCooked } from './meal-dish-switcher.tsx'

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

describe('MealDishSwitcher', () => {
	test('renders quiet borderless horizontal text tabs with active ink weight and subtle cooked check', () => {
		const Stub = createRoutesStub([
			{
				path: '/recipes/:recipeId',
				Component: () => (
					<MealDishSwitcher
						activeRecipeId="r-1"
						mealContext={{
							id: 'm-1',
							date: '2026-11-16',
							label: 'dinner',
							items: [
								{
									id: 'mi-1',
									recipeId: 'r-1',
									recipeTitle: 'Roast Chicken',
									scaleMultiplier: 1,
									cooked: false,
								},
								{
									id: 'mi-2',
									recipeId: 'r-2',
									recipeTitle: 'Herb Potatoes',
									scaleMultiplier: 2,
									cooked: true,
								},
							],
						}}
					/>
				),
			},
			{ path: '/plan', action: async () => ({ status: 'success' }) },
		])
		render(
			<Stub initialEntries={['/recipes/r-1?mealId=m-1&mealItemId=mi-1']} />,
		)
		const activeTab = screen.getByRole('link', { name: 'Roast Chicken' })
		const inactiveTab = screen.getByRole('link', { name: /Herb Potatoes/ })
		expect(activeTab).toHaveAttribute('aria-current', 'page')
		expect(activeTab.className).toContain('focus-visible:ring-inset')
		expect(activeTab.className).toContain('text-foreground')
		expect(activeTab.className).not.toContain('bg-card')
		expect(activeTab.className).not.toContain('rounded-full')
		expect(inactiveTab.className).toContain('text-muted-foreground')
		expect(inactiveTab.className).not.toContain('bg-card')
		expect(inactiveTab.querySelector('svg')).not.toBeNull()
	})
})
