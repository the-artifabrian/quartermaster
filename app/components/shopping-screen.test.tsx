/**
 * @vitest-environment jsdom
 */
import { render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { createRoutesStub } from 'react-router'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { shoppingOutboxManager } from '#app/utils/shopping-outbox-manager.ts'
import { ShoppingListRoute } from './shopping-screen.tsx'

vi.mock('#app/components/shopping-live-refresh.tsx', () => ({
	ShoppingListLiveRefresh: () => null,
}))

function makeItem(id: string, name: string, checked = false) {
	return {
		id,
		listId: 'list-1',
		name,
		quantity: null,
		unit: null,
		checked,
		checkVersion: 1,
		lastCheckMutationId: null,
		source: 'manual',
		horizon: 'next',
		createdAt: new Date('2026-12-01T10:00:00.000Z'),
		display: { quantity: null, unit: null, combined: false },
		mealSources: [],
	}
}

function renderShopping(
	items = [makeItem('1', 'Milk'), makeItem('2', 'Eggs', true)],
) {
	const Stub = createRoutesStub([
		{
			id: 'root',
			path: '/',
			loader: () => ({ demoExpiresAt: null }),
			HydrateFallback: () => null,
			children: [
				{
					path: '/shopping',
					Component: () => (
						<ShoppingListRoute
							{...({
								loaderData: {
									shoppingList: { id: 'list-1', items },
									hasMealPlan: false,
									weeksWithPlans: [],
								},
							} as unknown as Parameters<typeof ShoppingListRoute>[0])}
						/>
					),
					action: async () => ({ status: 'success' }),
				},
			],
		},
	])
	return render(<Stub initialEntries={['/shopping']} />)
}

describe('ShoppingListRoute', () => {
	const originalOnLine = Object.getOwnPropertyDescriptor(
		Navigator.prototype,
		'onLine',
	)

	beforeEach(() => {
		sessionStorage.clear()
		Object.defineProperty(navigator, 'onLine', {
			configurable: true,
			get: () => true,
		})
	})

	afterEach(async () => {
		await shoppingOutboxManager.clearOnLogout()
		vi.restoreAllMocks()
		if (originalOnLine) {
			Object.defineProperty(Navigator.prototype, 'onLine', originalOnLine)
		}
	})

	test('shows quiet inline offline strip with waiting count on /shopping', async () => {
		await shoppingOutboxManager.setScope({ userId: 'u1', householdId: 'h1' })
		Object.defineProperty(navigator, 'onLine', {
			configurable: true,
			get: () => false,
		})

		renderShopping()
		expect(
			await screen.findByText('Offline · changes sync when you reconnect'),
		).toBeVisible()

		await shoppingOutboxManager.enqueueAdd({
			listId: 'list-1',
			name: 'Butter',
			horizon: 'next',
		})
		expect(
			await screen.findByText('Offline · 1 change waiting to sync'),
		).toBeVisible()

		await shoppingOutboxManager.enqueueAdd({
			listId: 'list-1',
			name: 'Bread',
			horizon: 'next',
		})
		expect(
			await screen.findByText('Offline · 2 changes waiting to sync'),
		).toBeVisible()
	})

	test('renders checks.notices inside a bg-muted inset with a 44px Dismiss button', async () => {
		vi.spyOn(shoppingOutboxManager, 'getNotices').mockReturnValue([
			'Rice: This item changed. Check its current amount before checking again.',
		])
		const clearSpy = vi.spyOn(shoppingOutboxManager, 'clearNotices')

		renderShopping()
		const alert = await screen.findByRole('alert')
		expect(alert).toHaveClass('bg-muted')
		expect(alert).toHaveTextContent('Rice: This item changed.')

		const dismiss = screen.getByRole('button', { name: 'Dismiss notices' })
		expect(dismiss).toHaveClass('size-11')
		await userEvent.click(dismiss)
		expect(clearSpy).toHaveBeenCalledWith('list-1')
	})

	test('Checked section in Next shop defaults expanded, collapses, and remembers state for the session', async () => {
		const { unmount } = renderShopping()

		const toggle = await screen.findByRole('button', { name: /Checked/ })
		expect(toggle).toHaveAttribute('aria-expanded', 'true')

		await userEvent.click(toggle)
		expect(toggle).toHaveAttribute('aria-expanded', 'false')
		expect(sessionStorage.getItem('qm:shopping:checked-expanded')).toBe('false')

		unmount()
		renderShopping()
		await waitFor(() => {
			expect(screen.getByRole('button', { name: /Checked/ })).toHaveAttribute(
				'aria-expanded',
				'false',
			)
		})
	})
})
