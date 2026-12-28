/**
 * @vitest-environment jsdom
 */
import { render, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { createRoutesStub } from 'react-router'
import { describe, expect, test, vi } from 'vitest'
import { WarningBanner } from './shopping-warning-banner.tsx'

function renderBanner(
	actionData: Record<string, unknown>,
	props: { onDismiss?: () => void; onAddAnyway?: () => void } = {},
) {
	const onDismiss = props.onDismiss ?? vi.fn()
	const Stub = createRoutesStub([
		{
			path: '/shopping',
			Component: () => (
				<WarningBanner
					actionData={actionData}
					onDismiss={onDismiss}
					onAddAnyway={props.onAddAnyway}
				/>
			),
			action: async () => ({ status: 'success' }),
		},
	])
	render(<Stub initialEntries={['/shopping']} />)
	return { onDismiss }
}

describe('WarningBanner', () => {
	test('already_on_list removes "Tap + to add anyway", adds Add anyway button with 44px target, and calls onAddAnyway', async () => {
		const onAddAnyway = vi.fn()
		const { onDismiss } = renderBanner(
			{
				status: 'warning',
				warningType: 'already_on_list',
				existingName: 'Milk',
				existingQuantity: '1',
				existingUnit: 'L',
				submittedName: 'Milk',
				submittedQuantity: '1',
				submittedUnit: 'L',
				targetHorizon: 'next',
			},
			{ onAddAnyway },
		)

		expect(screen.queryByText(/Tap \+ to add anyway/i)).toBeNull()

		const addAnyway = await screen.findByRole('button', { name: 'Add anyway' })
		const cancel = screen.getByRole('button', { name: 'Cancel' })

		expect(addAnyway).toHaveClass('min-h-11')
		expect(cancel).toHaveClass('min-h-11')

		await userEvent.click(addAnyway)
		expect(onAddAnyway).toHaveBeenCalledTimes(1)

		await userEvent.click(cancel)
		expect(onDismiss).toHaveBeenCalledTimes(1)
	})

	test('move_to_section gives Move to and Cancel 44px touch targets', async () => {
		renderBanner({
			status: 'warning',
			warningType: 'move_to_section',
			existingName: 'Olive oil',
			existingHorizon: 'later',
			targetHorizon: 'next',
			itemId: 'item-1',
		})

		const move = await screen.findByRole('button', {
			name: 'Move to Next shop',
		})
		const cancel = screen.getByRole('button', { name: 'Cancel' })

		expect(move).toHaveClass('min-h-11')
		expect(cancel).toHaveClass('min-h-11')
	})

	test('disables Add anyway while submission is pending to prevent double POSTs', async () => {
		const onAddAnyway = vi.fn()
		const Stub = createRoutesStub([
			{
				path: '/shopping',
				Component: () => (
					<WarningBanner
						actionData={{
							status: 'warning',
							warningType: 'already_on_list',
							existingName: 'Milk',
							submittedName: 'Milk',
							targetHorizon: 'next',
						}}
						onDismiss={vi.fn()}
						onAddAnyway={onAddAnyway}
						addAnywayDisabled
					/>
				),
			},
		])
		render(<Stub initialEntries={['/shopping']} />)

		const addAnyway = await screen.findByRole('button', { name: 'Add anyway' })
		expect(addAnyway).toBeDisabled()
		await userEvent.click(addAnyway)
		expect(onAddAnyway).not.toHaveBeenCalled()
	})

	test('compact mode renders a single-row inline prompt with 44px touch targets', async () => {
		const onAddAnyway = vi.fn()
		const onDismiss = vi.fn()
		const Stub = createRoutesStub([
			{
				path: '/shopping',
				Component: () => (
					<WarningBanner
						compact
						actionData={{
							status: 'warning',
							warningType: 'already_on_list',
							existingName: 'Milk',
							submittedName: 'Milk',
							targetHorizon: 'next',
						}}
						onDismiss={onDismiss}
						onAddAnyway={onAddAnyway}
					/>
				),
			},
		])
		render(<Stub initialEntries={['/shopping']} />)

		const addAnyway = await screen.findByRole('button', { name: 'Add anyway' })
		const cancel = screen.getByRole('button', { name: 'Cancel' })
		expect(screen.getByText('Milk already on list')).toBeVisible()
		expect(addAnyway).toHaveClass('min-h-11')
		expect(cancel).toHaveClass('min-h-11')
		await userEvent.click(addAnyway)
		expect(onAddAnyway).toHaveBeenCalledTimes(1)
		await userEvent.click(cancel)
		expect(onDismiss).toHaveBeenCalledTimes(1)
	})
})
