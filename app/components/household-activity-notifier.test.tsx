/**
 * @vitest-environment jsdom
 */
import { act, render } from '@testing-library/react'
import { useEffect } from 'react'
import { createRoutesStub, useNavigate } from 'react-router'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
type HouseholdEvent = {
	id: string
	householdId: string
	userId: string
	username: string
	type: string
	payload: Record<string, unknown>
	createdAt: string
}
import { HouseholdActivityNotifier } from './household-activity-notifier.tsx'

const toastMock = vi.fn()
vi.mock('sonner', () => ({
	toast: (...args: unknown[]) => toastMock(...args),
}))

let listeners: Array<(event: HouseholdEvent) => void> = []
const subscribeMock = vi.fn((listener: (event: HouseholdEvent) => void) => {
	listeners.push(listener)
	return () => {
		listeners = listeners.filter((l) => l !== listener)
	}
})

vi.mock('#app/utils/household-event-source.client.tsx', () => ({
	subscribeToHouseholdEvents: (listener: (event: HouseholdEvent) => void) =>
		subscribeMock(listener),
}))

vi.mock('#app/utils/user.ts', () => ({
	useOptionalUser: () => ({ id: 'me' }),
}))

function emit(event: Partial<HouseholdEvent> & { type: string }) {
	const full: HouseholdEvent = {
		id: `evt-${Math.random()}`,
		householdId: 'h1',
		userId: 'other-user',
		username: 'Alex',
		payload: {},
		createdAt: new Date().toISOString(),
		...event,
	}
	for (const listener of listeners) listener(full)
}

function renderNotifier(initialPath: string) {
	const navRef: { current: (path: string) => void } = { current: () => {} }
	function Host() {
		const navigate = useNavigate()
		useEffect(() => {
			navRef.current = (path: string) => void navigate(path)
		}, [navigate])
		return <HouseholdActivityNotifier />
	}
	const Stub = createRoutesStub([
		{
			id: 'root',
			path: '*',
			loader: () => ({ householdId: 'h1' }),
			HydrateFallback: () => null,
			Component: Host,
		},
	])
	render(<Stub initialEntries={[initialPath]} />)
	return { navigateTo: (path: string) => navRef.current(path) }
}

describe('HouseholdActivityNotifier', () => {
	beforeEach(() => {
		vi.useFakeTimers()
		listeners = []
		subscribeMock.mockClear()
		toastMock.mockClear()
	})

	afterEach(() => {
		vi.useRealTimers()
	})

	test('silences all shopping_list_* co-shopping toasts when already on /shopping', async () => {
		renderNotifier('/shopping')
		await act(async () => {
			await vi.advanceTimersByTimeAsync(10)
		})

		for (const type of [
			'shopping_list_item_added',
			'shopping_list_item_edited',
			'shopping_list_item_deleted',
			'shopping_list_item_toggled',
			'shopping_list_generated',
			'shopping_list_cleared',
			'shopping_list_restored',
		]) {
			emit({ type, payload: { name: 'Milk' } })
		}

		await act(async () => {
			await vi.advanceTimersByTimeAsync(350)
		})

		expect(toastMock).not.toHaveBeenCalled()
	})

	test('keeps View action when on a different route (/plan)', async () => {
		renderNotifier('/plan')
		await act(async () => {
			await vi.advanceTimersByTimeAsync(10)
		})

		emit({
			type: 'shopping_list_item_added',
			payload: { name: 'Milk' },
		})

		await act(async () => {
			await vi.advanceTimersByTimeAsync(350)
		})

		expect(toastMock).toHaveBeenCalledTimes(1)
		const [, options] = toastMock.mock.calls[0] as [
			string,
			{ action?: { label: string } },
		]
		expect(options.action?.label).toBe('View')
	})

	test('silences per-item shopping_list_item_toggled toasts when already on /shopping', async () => {
		renderNotifier('/shopping')
		await act(async () => {
			await vi.advanceTimersByTimeAsync(10)
		})

		emit({
			type: 'shopping_list_item_toggled',
			payload: { name: 'Milk', checked: true },
		})

		await act(async () => {
			await vi.advanceTimersByTimeAsync(350)
		})

		expect(toastMock).not.toHaveBeenCalled()
	})

	test('shows shopping_list_item_toggled toast with View when on /plan', async () => {
		renderNotifier('/plan')
		await act(async () => {
			await vi.advanceTimersByTimeAsync(10)
		})

		emit({
			type: 'shopping_list_item_toggled',
			payload: { name: 'Milk', checked: true },
		})

		await act(async () => {
			await vi.advanceTimersByTimeAsync(350)
		})

		expect(toastMock).toHaveBeenCalledTimes(1)
		const [message, options] = toastMock.mock.calls[0] as [
			string,
			{ action?: { label: string } },
		]
		expect(message).toContain('checked off Milk')
		expect(options.action?.label).toBe('View')
	})

	test('ignores own-user events on any route', async () => {
		renderNotifier('/plan')
		await act(async () => {
			await vi.advanceTimersByTimeAsync(10)
		})

		emit({
			userId: 'me',
			type: 'shopping_list_item_added',
			payload: { name: 'Eggs' },
		})

		await act(async () => {
			await vi.advanceTimersByTimeAsync(350)
		})

		expect(toastMock).not.toHaveBeenCalled()
	})

	test('does not tear down and resubscribe when navigating between routes', async () => {
		const { navigateTo } = renderNotifier('/plan')
		await act(async () => {
			await vi.advanceTimersByTimeAsync(10)
		})
		expect(subscribeMock).toHaveBeenCalledTimes(1)

		await act(async () => {
			navigateTo('/shopping')
			await vi.advanceTimersByTimeAsync(10)
		})
		expect(subscribeMock).toHaveBeenCalledTimes(1)

		emit({
			type: 'shopping_list_item_toggled',
			payload: { name: 'Milk', checked: true },
		})
		await act(async () => {
			await vi.advanceTimersByTimeAsync(350)
		})
		expect(toastMock).not.toHaveBeenCalled()
	})
})
