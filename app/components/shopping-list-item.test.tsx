/**
 * @vitest-environment jsdom
 */
import { render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { createRoutesStub } from 'react-router'
import { describe, expect, test, vi } from 'vitest'
import { type useShoppingChecks } from '#app/hooks/use-shopping-checks.tsx'
import { type DisplayShoppingItem } from '#app/utils/shopping-optimistic.ts'
import { shoppingOutboxManager } from '#app/utils/shopping-outbox-manager.ts'
import { ShoppingListItemCard } from './shopping-list-item.tsx'

function makeItem(
	overrides: Partial<DisplayShoppingItem> & { queuedKey?: string } = {},
): DisplayShoppingItem & { queuedKey?: string } {
	return {
		id: 'item-1',
		listId: 'list-1',
		name: 'Garlic',
		quantity: '2',
		unit: 'cloves',
		checked: false,
		checkVersion: 1,
		lastCheckMutationId: null,
		source: 'manual',
		horizon: 'next',
		createdAt: new Date('2026-12-01T10:00:00.000Z'),
		display: { quantity: '2', unit: 'cloves', combined: false },
		...overrides,
	}
}

function makeChecks(
	overrides: Partial<ReturnType<typeof useShoppingChecks>> = {},
): ReturnType<typeof useShoppingChecks> {
	return {
		items: [],
		pendingIds: [],
		notices: [],
		dismissNotices: vi.fn(),
		state: () => undefined,
		savedChecked: (item) => item.checked,
		toggle: vi.fn(),
		retry: vi.fn(),
		...overrides,
	}
}

function renderCard(
	item: DisplayShoppingItem & { queuedKey?: string },
	checks = makeChecks(),
	extra: { isVoiceAdded?: boolean } = {},
) {
	const Stub = createRoutesStub([
		{
			path: '/shopping',
			Component: () => (
				<ShoppingListItemCard
					item={item}
					checks={checks}
					isVoiceAdded={extra.isVoiceAdded}
				/>
			),
			action: async () => ({ status: 'success' }),
		},
	])
	render(<Stub initialEntries={['/shopping']} />)
}

describe('ShoppingListItemCard', () => {
	test('disables the item actions menu trigger for in-flight optimistic items without queuedKey', async () => {
		renderCard(makeItem({ id: 'optimistic:garlic' }))
		const trigger = await screen.findByRole('button', { name: 'Item actions' })
		expect(trigger).toBeDisabled()
	})

	test('queued items offer only local Remove wired to takeBackQueuedAdd and show a quiet pending indicator', async () => {
		const takeBackSpy = vi
			.spyOn(shoppingOutboxManager, 'takeBackQueuedAdd')
			.mockResolvedValue(true)

		renderCard(
			makeItem({
				id: 'optimistic:garlic',
				queuedKey: 'u1:h1:add:next:garlic',
			}),
		)

		expect(await screen.findByText('Waiting to sync')).toBeVisible()

		const trigger = screen.getByRole('button', { name: 'Item actions' })
		expect(trigger).not.toBeDisabled()
		await userEvent.click(trigger)

		expect(screen.queryByRole('menuitem', { name: 'Edit' })).toBeNull()
		expect(screen.queryByRole('menuitem', { name: 'Delete' })).toBeNull()

		const remove = await screen.findByRole('menuitem', { name: 'Remove' })
		await userEvent.click(remove)

		await waitFor(() =>
			expect(takeBackSpy).toHaveBeenCalledWith('u1:h1:add:next:garlic'),
		)
		takeBackSpy.mockRestore()
	})

	test('shows quiet visible pending indicator and pauses online-only mutations for queued checks', async () => {
		renderCard(
			makeItem({ id: 'item-queued' }),
			makeChecks({ state: () => 'queued' }),
		)
		expect(await screen.findByText('Waiting to sync')).toBeVisible()
		const trigger = screen.getByRole('button', { name: 'Item actions' })
		expect(trigger).not.toBeDisabled()
		await userEvent.click(trigger)
		expect(
			await screen.findByText('Waiting to sync · try again once synced'),
		).toBeVisible()
		expect(
			screen.getByRole('menuitem', { name: 'Move to Later' }),
		).toHaveAttribute('data-disabled')
		expect(screen.getByRole('menuitem', { name: 'Edit' })).toHaveAttribute(
			'data-disabled',
		)
		expect(screen.getByRole('menuitem', { name: 'Delete' })).toHaveAttribute(
			'data-disabled',
		)
	})

	test('disables online-only mutations and shows offline note when navigator is offline', async () => {
		const original = Object.getOwnPropertyDescriptor(
			Navigator.prototype,
			'onLine',
		)
		Object.defineProperty(navigator, 'onLine', {
			configurable: true,
			get: () => false,
		})
		try {
			renderCard(makeItem({ id: 'item-offline' }))
			await userEvent.click(
				await screen.findByRole('button', { name: 'Item actions' }),
			)
			expect(
				await screen.findByText('Offline · reconnect to edit, move, or delete'),
			).toBeVisible()
			expect(
				screen.getByRole('menuitem', { name: 'Move to Later' }),
			).toHaveAttribute('data-disabled')
			expect(screen.getByRole('menuitem', { name: 'Edit' })).toHaveAttribute(
				'data-disabled',
			)
			expect(screen.getByRole('menuitem', { name: 'Delete' })).toHaveAttribute(
				'data-disabled',
			)
		} finally {
			if (original)
				Object.defineProperty(Navigator.prototype, 'onLine', original)
		}
	})

	test('allows deleting an individual checked item via menu and uses capitalized Shopping item aria-label', async () => {
		renderCard(makeItem({ id: 'item-checked', name: 'Oats', checked: true }))
		expect(
			await screen.findByRole('group', { name: 'Oats Shopping item' }),
		).toBeVisible()
		await userEvent.click(screen.getByRole('button', { name: 'Item actions' }))
		expect(screen.queryByRole('menuitem', { name: 'Edit' })).toBeNull()
		expect(
			await screen.findByRole('menuitem', { name: 'Delete' }),
		).toBeVisible()
	})

	test('highlights live-added rows briefly with bg-primary-tint when unchecked', async () => {
		const Stub = createRoutesStub([
			{
				path: '/shopping',
				Component: () => (
					<ShoppingListItemCard
						item={makeItem({ name: 'Pears' })}
						checks={makeChecks()}
						isLiveAdded
					/>
				),
			},
		])
		render(<Stub initialEntries={['/shopping']} />)
		const group = await screen.findByRole('group', {
			name: 'Pears Shopping item',
		})
		expect(group.querySelector('.bg-primary-tint')).not.toBeNull()
	})

	test('keeps provenance out of primary rows and places provenance above Delete in menu', async () => {
		const sources = [
			{
				mealId: 'm1',
				dateStr: '2026-12-27',
				label: 'dinner',
				title: 'Pasta',
				amounts: [{ quantity: '2', unit: 'cloves' }],
			},
			{
				mealId: 'm2',
				dateStr: '2026-12-28',
				label: 'dinner',
				title: 'Soup',
				amounts: [{ quantity: '1', unit: 'clove' }],
			},
		]

		renderCard(
			makeItem({
				source: 'generated',
				mealSources: sources,
				display: { quantity: '3', unit: 'cloves', combined: true },
			}),
		)

		expect(
			await screen.findByRole('group', { name: 'Garlic Shopping item' }),
		).toBeVisible()
		expect(screen.queryByText('2 Meals')).toBeNull()
		expect(screen.queryByText('From Plan')).toBeNull()

		await userEvent.click(screen.getByRole('button', { name: 'Item actions' }))
		const provenance = await screen.findByTestId('shopping-item-provenance')
		const del = screen.getByRole('menuitem', { name: 'Delete' })
		expect(
			provenance.compareDocumentPosition(del) &
				Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy()
	})
})
