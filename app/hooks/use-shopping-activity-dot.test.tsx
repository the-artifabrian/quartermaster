/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { expect, test, vi } from 'vitest'

let emit: ((event: { type: string }) => void) | null = null

vi.mock('#app/utils/household-event-source.client.tsx', () => ({
	subscribeToHouseholdEvents: (cb: (event: { type: string }) => void) => {
		emit = cb
		return () => {
			if (emit === cb) emit = null
		}
	},
}))

import { useShoppingActivityDot } from './use-shopping-activity-dot.ts'

test('clears activity dot when identity changes', () => {
	const wrapper = ({ children }: { children: React.ReactNode }) => (
		<MemoryRouter initialEntries={['/plan']}>{children}</MemoryRouter>
	)

	const { result, rerender } = renderHook(
		({ enabled, identity }) => useShoppingActivityDot(enabled, identity),
		{
			initialProps: { enabled: true, identity: 'u1-h1' as string | null },
			wrapper,
		},
	)

	expect(result.current).toBe(false)

	act(() => {
		emit?.({ type: 'shopping_list_item_added' })
	})
	expect(result.current).toBe(true)

	rerender({ enabled: true, identity: 'u1-h2' })
	expect(result.current).toBe(false)

	act(() => {
		emit?.({ type: 'shopping_list_item_added' })
	})
	expect(result.current).toBe(true)

	rerender({ enabled: true, identity: null })
	expect(result.current).toBe(false)
})
