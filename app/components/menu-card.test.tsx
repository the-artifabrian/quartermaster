/**
 * @vitest-environment jsdom
 */
import { render, screen } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { describe, expect, test } from 'vitest'
import { formatGuestCount, MenuCard } from './menu-card.tsx'

describe('formatGuestCount', () => {
	test('formats singular and plural guest counts', () => {
		expect(formatGuestCount(1)).toBe('1 guest')
		expect(formatGuestCount(2)).toBe('2 guests')
		expect(formatGuestCount(12)).toBe('12 guests')
	})

	test('returns null for empty or non-positive counts', () => {
		expect(formatGuestCount(null)).toBeNull()
		expect(formatGuestCount(undefined)).toBeNull()
		expect(formatGuestCount(0)).toBeNull()
	})
})

describe('MenuCard', () => {
	test('renders singular guest copy and recipe count + names summary', () => {
		const router = createMemoryRouter(
			[
				{
					id: 'root',
					path: '/',
					element: (
						<MenuCard
							id="menu-1"
							title="Solo Supper"
							defaultGuestCount={1}
							recipes={[
								{ title: 'Roast Chicken' },
								{ title: 'Lemon Potatoes' },
							]}
						/>
					),
				},
			],
			{ initialEntries: ['/'] },
		)
		render(<RouterProvider router={router} />)

		expect(screen.getAllByText('2 Recipes').length).toBeGreaterThanOrEqual(1)
		expect(
			screen.getAllByText('Roast Chicken, Lemon Potatoes').length,
		).toBeGreaterThanOrEqual(1)
		expect(screen.getByText('1 guest')).toBeInTheDocument()
		expect(screen.getByText('guest')).toBeInTheDocument()
		expect(screen.queryByText('1 guests')).not.toBeInTheDocument()
		expect(screen.queryByText('guests')).not.toBeInTheDocument()
	})

	test('renders singular "1 Recipe" and plural phone sr-only "guests"', () => {
		const router = createMemoryRouter(
			[
				{
					id: 'root',
					path: '/',
					element: (
						<MenuCard
							id="menu-2"
							title="Dinner for Four"
							defaultGuestCount={4}
							recipes={[{ title: 'Pasta' }]}
						/>
					),
				},
			],
			{ initialEntries: ['/'] },
		)
		render(<RouterProvider router={router} />)

		expect(screen.getAllByText('1 Recipe').length).toBeGreaterThanOrEqual(1)
		expect(screen.getByText('4 guests')).toBeInTheDocument()
		expect(screen.getByText('guests')).toBeInTheDocument()
	})

	test('prefers description over recipe names on both phone and desktop', () => {
		const router = createMemoryRouter(
			[
				{
					id: 'root',
					path: '/',
					element: (
						<MenuCard
							id="menu-3"
							title="Sunday Table"
							description="Easy late lunch"
							recipes={[{ title: 'Roast Chicken' }, { title: 'Green Salad' }]}
						/>
					),
				},
			],
			{ initialEntries: ['/'] },
		)
		render(<RouterProvider router={router} />)

		expect(screen.getAllByText('Easy late lunch')).toHaveLength(2)
		expect(screen.queryByText('Roast Chicken, Green Salad')).toBeNull()
	})
})
