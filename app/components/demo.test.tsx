/**
 * @vitest-environment jsdom
 */
import { fireEvent, render, screen } from '@testing-library/react'
import { createRoutesStub } from 'react-router'
import { beforeAll, describe, expect, test, vi } from 'vitest'
import { DemoBanner } from './demo.tsx'

// jsdom does not implement ResizeObserver, which DemoBanner uses to publish its
// height to `--demo-banner-h`.
beforeAll(() => {
	globalThis.ResizeObserver = class {
		observe() {}
		unobserve() {}
		disconnect() {}
	}
})

function renderDemoBanner() {
	const demoAction = vi.fn(async () => ({ ok: true }))
	const Stub = createRoutesStub([
		{
			id: 'root',
			path: '/',
			loader: () => ({
				demoExpiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
				demoMsLeft: 60 * 60_000,
			}),
			HydrateFallback: () => null,
			Component: () => <DemoBanner />,
		},
		{
			path: '/demo',
			action: demoAction,
		},
	])
	render(<Stub initialEntries={['/']} />)
	return { demoAction }
}

describe('DemoBanner Sign up confirm guard', () => {
	test('opens a confirm sheet instead of ending the demo on first tap, and Cancel keeps the demo running', async () => {
		const { demoAction } = renderDemoBanner()

		const signUpButton = await screen.findByRole('button', { name: 'Sign up' })
		fireEvent.click(signUpButton)

		const dialog = await screen.findByRole('dialog', {
			name: 'End this demo and sign up?',
		})
		expect(dialog).toBeTruthy()
		expect(screen.getByText('Your demo changes won’t be kept.')).toBeTruthy()
		expect(demoAction).not.toHaveBeenCalled()

		fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
		expect(dialog.getAttribute('data-state')).toBe('closed')
		expect(demoAction).not.toHaveBeenCalled()
	})

	test('keeps the underlying /demo end form wired to the confirm button', async () => {
		renderDemoBanner()

		const signUpButton = await screen.findByRole('button', { name: 'Sign up' })
		const form = signUpButton.closest('form')
		expect(form?.getAttribute('action')).toBe('/demo')
		expect(form?.getAttribute('method')?.toLowerCase()).toBe('post')
		expect(
			form?.querySelector<HTMLInputElement>('input[name="intent"]')?.value,
		).toBe('end')
		expect(
			form?.querySelector<HTMLInputElement>('input[name="redirectTo"]')?.value,
		).toBe('/signup')

		fireEvent.click(signUpButton)
		const dialog = await screen.findByRole('dialog', {
			name: 'End this demo and sign up?',
		})
		const confirmButton = dialog.querySelector<HTMLButtonElement>(
			'button[type="submit"]',
		)
		expect(confirmButton?.textContent).toBe('Sign up')
		expect(confirmButton?.getAttribute('form')).toBe(form?.id)
		expect(confirmButton?.className).toContain('bg-primary-fill')
		expect(confirmButton?.className).not.toContain('bg-destructive')
	})
})
