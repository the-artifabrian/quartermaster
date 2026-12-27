/**
 * @vitest-environment jsdom
 */
import { act, render } from '@testing-library/react'
import { createRoutesStub } from 'react-router'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { OfflineIndicator } from './offline-indicator.tsx'

function setOnLine(value: boolean) {
	Object.defineProperty(navigator, 'onLine', {
		configurable: true,
		get: () => value,
	})
}

function renderAt(path: string) {
	const Stub = createRoutesStub([
		{
			path: '*',
			Component: OfflineIndicator,
		},
	])
	return render(<Stub initialEntries={[path]} />)
}

describe('OfflineIndicator', () => {
	const originalOnLine = Object.getOwnPropertyDescriptor(
		Navigator.prototype,
		'onLine',
	)

	beforeEach(() => {
		setOnLine(true)
		vi.spyOn(toast, 'warning').mockImplementation(() => 'offline-indicator')
		vi.spyOn(toast, 'dismiss').mockImplementation(() => '')
	})

	afterEach(() => {
		// Reset module-level `shown` flag by simulating coming back online once.
		setOnLine(true)
		vi.restoreAllMocks()
		if (originalOnLine) {
			Object.defineProperty(Navigator.prototype, 'onLine', originalOnLine)
		}
	})

	test('hydrating online on /shopping does not call toast.dismiss prematurely', () => {
		renderAt('/shopping')
		expect(toast.warning).not.toHaveBeenCalled()
		expect(toast.dismiss).not.toHaveBeenCalled()
	})

	test('suppresses the floating offline toast on /shopping', () => {
		setOnLine(false)
		renderAt('/shopping')
		expect(toast.warning).not.toHaveBeenCalled()
	})

	test('shows accurate offline copy on non-Shopping routes and dismisses on reconnect', () => {
		setOnLine(false)
		renderAt('/plan')

		expect(toast.warning).toHaveBeenCalledWith("You're offline", {
			id: 'offline-indicator',
			description:
				'Shopping checks and adds will sync when you reconnect. Other changes won’t save.',
			duration: Infinity,
		})

		act(() => {
			setOnLine(true)
			window.dispatchEvent(new Event('online'))
		})
		expect(toast.dismiss).toHaveBeenCalledWith('offline-indicator')
	})

	test('dismisses the toast when navigating from /plan to /shopping while offline and re-shows on /plan', async () => {
		setOnLine(false)
		let goTo!: (path: string) => void
		const Stub = createRoutesStub([
			{
				path: '*',
				Component: function Wrapper() {
					return <OfflineIndicator />
				},
			},
		])
		// Use window history push/pop through router by testing via separate route switch
		const { rerender } = render(<Stub initialEntries={['/plan']} />)
		expect(toast.warning).toHaveBeenCalledTimes(1)

		// Mount a fresh router at /shopping (simulates moving onto /shopping while `shown` is true)
		rerender(<Stub key="shopping" initialEntries={['/shopping']} />)
		expect(toast.dismiss).toHaveBeenCalledWith('offline-indicator')
		void goTo

		// Going back to /plan shows the toast again
		rerender(<Stub key="plan-again" initialEntries={['/plan']} />)
		expect(toast.warning).toHaveBeenCalledTimes(2)

		// Clean up module `shown` flag
		act(() => {
			setOnLine(true)
			window.dispatchEvent(new Event('online'))
		})
	})
})
