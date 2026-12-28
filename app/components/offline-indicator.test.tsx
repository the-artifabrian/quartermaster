/**
 * @vitest-environment jsdom
 */
import { act, render } from '@testing-library/react'
import { createRoutesStub } from 'react-router'
import { toast } from 'sonner'
import { describe, expect, test, vi } from 'vitest'
import { OfflineIndicator } from './offline-indicator.tsx'

function setOnLine(value: boolean) {
	Object.defineProperty(navigator, 'onLine', {
		configurable: true,
		get: () => value,
	})
}

function setupOfflineTest(initialOnline = true) {
	const originalOnLine = Object.getOwnPropertyDescriptor(
		Navigator.prototype,
		'onLine',
	)
	setOnLine(initialOnline)
	const warningSpy = vi
		.spyOn(toast, 'warning')
		.mockImplementation((_msg, opts) => opts?.id ?? '')
	const dismissSpy = vi.spyOn(toast, 'dismiss').mockImplementation(() => '')
	return {
		warningSpy,
		dismissSpy,
		[Symbol.dispose]() {
			// Reset module-level activeToastId by briefly mounting online.
			setOnLine(true)
			renderAt('/plan').unmount()
			vi.restoreAllMocks()
			if (originalOnLine) {
				Object.defineProperty(Navigator.prototype, 'onLine', originalOnLine)
			}
		},
	}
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
	test('hydrating online on /shopping does not call toast.dismiss prematurely', () => {
		using env = setupOfflineTest(true)
		renderAt('/shopping')
		expect(env.warningSpy).not.toHaveBeenCalled()
		expect(env.dismissSpy).not.toHaveBeenCalled()
	})

	test('suppresses the floating offline toast on /shopping and /staples', () => {
		using env = setupOfflineTest(false)
		renderAt('/shopping')
		expect(env.warningSpy).not.toHaveBeenCalled()
		renderAt('/staples')
		expect(env.warningSpy).not.toHaveBeenCalled()
	})

	test('shows accurate offline copy on non-Shopping routes and dismisses on reconnect', () => {
		using env = setupOfflineTest(false)
		renderAt('/plan')

		expect(env.warningSpy).toHaveBeenCalledTimes(1)
		const [message, opts] = env.warningSpy.mock.calls[0]!
		expect(message).toBe("You're offline")
		expect(opts).toMatchObject({
			description:
				'Shopping checks and adds will sync when you reconnect. Other changes won’t save.',
			duration: Infinity,
		})
		const shownId = opts?.id
		expect(typeof shownId).toBe('string')

		act(() => {
			setOnLine(true)
			window.dispatchEvent(new Event('online'))
		})
		expect(env.dismissSpy).toHaveBeenCalledWith(shownId)
	})

	test('rotates toast IDs on rapid /plan -> /shopping -> /plan so delayed dismiss cannot close the fresh toast', () => {
		using env = setupOfflineTest(false)
		const Stub = createRoutesStub([
			{
				path: '*',
				Component: OfflineIndicator,
			},
		])

		const { rerender } = render(<Stub initialEntries={['/plan']} />)
		expect(env.warningSpy).toHaveBeenCalledTimes(1)
		const firstId = env.warningSpy.mock.calls[0]?.[1]?.id

		rerender(<Stub key="shopping" initialEntries={['/shopping']} />)
		expect(env.dismissSpy).toHaveBeenCalledWith(firstId)

		rerender(<Stub key="plan-again" initialEntries={['/plan']} />)
		expect(env.warningSpy).toHaveBeenCalledTimes(2)
		const secondId = env.warningSpy.mock.calls[1]?.[1]?.id
		expect(secondId).toBeTruthy()
		expect(secondId).not.toBe(firstId)
	})
})
