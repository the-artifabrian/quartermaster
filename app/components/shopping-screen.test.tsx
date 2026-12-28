/**
 * @vitest-environment jsdom
 */
import { render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { createRoutesStub } from 'react-router'
import { describe, expect, test, vi } from 'vitest'
import { shoppingOutboxManager } from '#app/utils/shopping-outbox-manager.ts'
import { ShoppingListRoute } from './shopping-screen.tsx'

vi.mock('#app/components/shopping-live-refresh.tsx', () => ({
	ShoppingListLiveRefresh: () => null,
}))

vi.mock('#app/utils/household-event-source.client.tsx', () => ({
	subscribeToHouseholdEvents: () => () => {},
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

function setupEnv() {
	const originalOnLine = Object.getOwnPropertyDescriptor(
		Navigator.prototype,
		'onLine',
	)
	sessionStorage.clear()
	Object.defineProperty(navigator, 'onLine', {
		configurable: true,
		get: () => true,
	})
	return {
		async [Symbol.asyncDispose]() {
			await shoppingOutboxManager.clearOnLogout()
			vi.restoreAllMocks()
			if (originalOnLine) {
				Object.defineProperty(Navigator.prototype, 'onLine', originalOnLine)
			}
		},
	}
}

function renderShopping(
	items = [makeItem('1', 'Milk'), makeItem('2', 'Eggs', true)],
	{ hasMealPlan = false } = {},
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
									hasMealPlan,
									weeksWithPlans: hasMealPlan
										? [
												{
													weekStart: '2026-12-28',
													label: 'Dec 28 – Jan 3',
													isCurrent: true,
												},
											]
										: [],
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
	test('shows quiet inline offline strip with waiting count on /shopping', async () => {
		await using _env = setupEnv()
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
		await using _env = setupEnv()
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

	test('Checked section in Next shop defaults expanded, collapses with data-checked-collapsed, and remembers state for the session', async () => {
		await using _env = setupEnv()
		const { unmount } = renderShopping()

		const toggle = await screen.findByRole('button', { name: 'Checked' })
		expect(toggle).toHaveAttribute('aria-expanded', 'true')
		const checkedRow = document.querySelector('[data-shopping-group="checked"]')
		expect(checkedRow).not.toHaveAttribute('data-checked-collapsed')

		await userEvent.click(toggle)
		expect(toggle).toHaveAttribute('aria-expanded', 'false')
		expect(checkedRow).toHaveAttribute('data-checked-collapsed')
		expect(sessionStorage.getItem('qm:shopping:checked-expanded')).toBe('false')

		unmount()
		renderShopping()
		await waitFor(() => {
			expect(screen.getByRole('button', { name: 'Checked' })).toHaveAttribute(
				'aria-expanded',
				'false',
			)
		})
	})

	test('hides Later (0) when empty, shows Later when populated without quick-add, and persists laterExpanded in sessionStorage', async () => {
		await using _env = setupEnv()
		const { unmount } = renderShopping([makeItem('1', 'Milk')])
		expect(screen.queryByRole('button', { name: /^Later/ })).toBeNull()
		unmount()

		const laterItems = [
			makeItem('1', 'Milk'),
			{ ...makeItem('2', 'Foil'), horizon: 'later' as const },
		]
		const view = renderShopping(laterItems)
		const toggle = await screen.findByRole('button', { name: /^Later/ })
		expect(toggle).toHaveAttribute('aria-expanded', 'false')

		await userEvent.click(toggle)
		expect(toggle).toHaveAttribute('aria-expanded', 'true')
		expect(screen.queryByPlaceholderText('Add to Later…')).toBeNull()
		expect(sessionStorage.getItem('qm:shopping:later-expanded')).toBe('true')

		view.unmount()
		renderShopping(laterItems)
		await waitFor(() => {
			expect(screen.getByRole('button', { name: /^Later/ })).toHaveAttribute(
				'aria-expanded',
				'true',
			)
		})
	})

	test('Everything is checked says checked items and shows a centered Clear N checked items button', async () => {
		await using _env = setupEnv()
		renderShopping([makeItem('1', 'Milk', true), makeItem('2', 'Eggs', true)])
		expect(
			await screen.findByRole('heading', { name: 'Everything is checked' }),
		).toBeVisible()
		expect(
			screen.getByText(
				'Clear the checked items when you are home, or add what you forgot.',
			),
		).toBeVisible()
		expect(
			screen.getByRole('button', {
				name: 'Clear 2 checked items from Next shop',
			}),
		).toHaveTextContent('Clear 2 checked items')
	})

	test('Nothing in Next shop offers a direct From Plan button and quiet From Staples link', async () => {
		await using _env = setupEnv()
		renderShopping([], { hasMealPlan: true })
		expect(
			await screen.findByRole('heading', { name: 'Nothing in Next shop' }),
		).toBeVisible()
		expect(screen.getAllByRole('button', { name: /^From Plan/ })).toHaveLength(
			1,
		)
		expect(screen.getByRole('link', { name: 'From Staples' })).toHaveAttribute(
			'href',
			'/staples',
		)
	})

	test('shows search from 12 items, uses serif heading when empty, includes clear button, and keeps search when shrinking below 12', async () => {
		await using _env = setupEnv()
		const twelve = Array.from({ length: 12 }, (_, i) =>
			makeItem(`i-${i}`, `Item ${i + 1}`),
		)
		const { useState } = await import('react')
		function Host() {
			const [items, updateItems] = useState(twelve)
			return (
				<>
					<button
						type="button"
						onClick={() => updateItems(twelve.slice(0, 10))}
					>
						Shrink list
					</button>
					<ShoppingListRoute
						{...({
							loaderData: {
								shoppingList: { id: 'list-1', items },
								hasMealPlan: false,
								weeksWithPlans: [],
							},
						} as unknown as Parameters<typeof ShoppingListRoute>[0])}
					/>
				</>
			)
		}
		const Stub = createRoutesStub([
			{
				id: 'root',
				path: '/',
				loader: () => ({ demoExpiresAt: null }),
				HydrateFallback: () => null,
				children: [{ path: '/shopping', Component: Host }],
			},
		])
		render(<Stub initialEntries={['/shopping']} />)
		const magnifier = await screen.findByRole('button', {
			name: 'Search Shopping',
		})
		await userEvent.click(magnifier)
		const input = screen.getByPlaceholderText('Search Shopping…')
		await userEvent.type(input, 'zzz')

		expect(
			screen.getByRole('heading', { name: /No items matching/i }),
		).toHaveClass('font-serif')
		await userEvent.click(
			screen.getByRole('button', { name: 'Clear the search field' }),
		)
		expect(input).toHaveValue('')

		// Shrinking below 12 keeps search visible for the session (searchKept).
		await userEvent.click(screen.getByRole('button', { name: 'Shrink list' }))
		expect(screen.getByPlaceholderText('Search Shopping…')).toBeVisible()
	})

	test('clears search and searchOpen when totalItems drops to 0 so empty state shows', async () => {
		await using _env = setupEnv()
		const twelve = Array.from({ length: 12 }, (_, i) =>
			makeItem(`i-${i}`, `Item ${i + 1}`),
		)
		const { useState } = await import('react')
		function Host() {
			const [items, updateItems] = useState(twelve)
			return (
				<>
					<button type="button" onClick={() => updateItems([])}>
						Clear all
					</button>
					<ShoppingListRoute
						{...({
							loaderData: {
								shoppingList: { id: 'list-1', items },
								hasMealPlan: false,
								weeksWithPlans: [],
							},
						} as unknown as Parameters<typeof ShoppingListRoute>[0])}
					/>
				</>
			)
		}
		const Stub = createRoutesStub([
			{
				id: 'root',
				path: '/',
				loader: () => ({ demoExpiresAt: null }),
				HydrateFallback: () => null,
				children: [{ path: '/shopping', Component: Host }],
			},
		])
		render(<Stub initialEntries={['/shopping']} />)
		await userEvent.click(
			await screen.findByRole('button', { name: 'Search Shopping' }),
		)
		await userEvent.type(screen.getByPlaceholderText('Search Shopping…'), 'zzz')
		expect(
			screen.getByRole('heading', { name: /No items matching/i }),
		).toBeVisible()

		await userEvent.click(screen.getByRole('button', { name: 'Clear all' }))
		expect(
			screen.getByRole('heading', { name: 'Nothing in Next shop' }),
		).toBeVisible()
		expect(
			screen.queryByRole('heading', { name: /No items matching/i }),
		).toBeNull()
		expect(screen.queryByPlaceholderText('Search Shopping…')).toBeNull()
	})
})
