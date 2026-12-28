/**
 * @vitest-environment jsdom
 */
import { render, screen } from '@testing-library/react'
import { createRoutesStub } from 'react-router'
import { describe, expect, test } from 'vitest'
import JoinHousehold from './join.tsx'

function renderJoin(props: {
	householdName: string
	inviterName: string | null
	currentHouseholdState: 'solo' | 'shared' | 'none'
	token?: string
}) {
	const Stub = createRoutesStub([
		{
			path: '/household/join',
			Component: () => (
				<JoinHousehold
					{...({
						loaderData: {
							householdName: props.householdName,
							inviterName: props.inviterName,
							currentHouseholdState: props.currentHouseholdState,
							token: props.token ?? 'tok-123',
						},
					} as unknown as React.ComponentProps<typeof JoinHousehold>)}
				/>
			),
		},
	])
	return render(<Stub initialEntries={['/household/join']} />)
}

describe('JoinHousehold view', () => {
	test('renders inviter name, household name, and solo-household move sentence flat on the page', async () => {
		const { container } = renderJoin({
			householdName: 'Sunday Table',
			inviterName: 'Alex Cook',
			currentHouseholdState: 'solo',
		})

		expect(await screen.findByText(/Alex Cook/)).toBeTruthy()
		expect(screen.getByText('Sunday Table')).toBeTruthy()
		expect(
			screen.getByText(
				'Your Recipes, Menus, Plan, Staples, and Shopping will move to Sunday Table.',
			),
		).toBeTruthy()
		expect(container.querySelector('.rounded-3xl.bg-muted')).toBeNull()
	})

	test('explains recipe copying and data staying behind for shared households', async () => {
		renderJoin({
			householdName: 'The Hosts',
			inviterName: 'sam_host',
			currentHouseholdState: 'shared',
		})

		expect(await screen.findByText(/sam_host/)).toBeTruthy()
		expect(
			screen.getByText(
				'Your Recipes will be copied to The Hosts. Your current Household’s Menus, Plan, Staples, and Shopping will stay behind.',
			),
		).toBeTruthy()
	})

	test('omits data-move sentence when the invitee has no current Household', async () => {
		renderJoin({
			householdName: 'The Hosts',
			inviterName: 'Sam Host',
			currentHouseholdState: 'none',
		})

		expect(await screen.findByText(/Sam Host/)).toBeTruthy()
		expect(screen.queryByText(/will move to/)).toBeNull()
		expect(screen.queryByText(/will be copied to/)).toBeNull()
	})

	test('falls back cleanly when inviterName is null', async () => {
		renderJoin({
			householdName: 'Weeknight Table',
			inviterName: null,
			currentHouseholdState: 'none',
		})

		expect(
			await screen.findByText(
				(_, el) =>
					el?.tagName === 'P' &&
					el.textContent === 'You’ve been invited to join Weeknight Table.',
			),
		).toBeTruthy()
	})
})
