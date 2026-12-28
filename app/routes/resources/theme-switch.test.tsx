/**
 * @vitest-environment jsdom
 */
import { fireEvent, render, screen } from '@testing-library/react'
import { createRoutesStub } from 'react-router'
import { describe, expect, test, vi } from 'vitest'
import { ThemeSwitch } from './theme-switch.tsx'

function renderThemeSwitch(
	userPreference?: 'system' | 'light' | 'dark' | null,
) {
	const submitted: Array<{ method: string; theme: FormDataEntryValue | null }> =
		[]
	const submitSpy = vi.fn(async ({ request }: { request: Request }) => {
		const formData = await request.formData()
		const theme = formData.get('theme')
		submitted.push({ method: request.method, theme })
		return { submittedTheme: theme }
	})
	const Stub = createRoutesStub([
		{
			id: 'root',
			path: '/',
			loader: () => ({
				requestInfo: {
					path: '/settings/profile',
					origin: 'http://localhost:3000',
					userPrefs: { theme: userPreference ?? null },
					hints: { theme: 'light' as const, timeZone: 'UTC' },
				},
			}),
			HydrateFallback: () => null,
			Component: () => <ThemeSwitch userPreference={userPreference} />,
		},
		{
			path: '/resources/theme-switch',
			action: submitSpy,
		},
	])
	render(<Stub initialEntries={['/']} />)
	return { submitSpy, submitted }
}

describe('ThemeSwitch segmented control', () => {
	test('renders System, Light, and Dark as a radiogroup defaulting to System', async () => {
		renderThemeSwitch(null)

		const group = await screen.findByRole('radiogroup', { name: 'Theme' })
		expect(group).toBeTruthy()
		expect(
			screen
				.getByRole('radio', { name: 'System' })
				.getAttribute('aria-checked'),
		).toBe('true')
		expect(
			screen.getByRole('radio', { name: 'Light' }).getAttribute('aria-checked'),
		).toBe('false')
		expect(
			screen.getByRole('radio', { name: 'Dark' }).getAttribute('aria-checked'),
		).toBe('false')
	})

	test('checks the active userPreference radio', async () => {
		renderThemeSwitch('dark')

		expect(
			(await screen.findByRole('radio', { name: 'Dark' })).getAttribute(
				'aria-checked',
			),
		).toBe('true')
		expect(
			screen
				.getByRole('radio', { name: 'System' })
				.getAttribute('aria-checked'),
		).toBe('false')
		expect(
			screen.getByRole('radio', { name: 'Light' }).getAttribute('aria-checked'),
		).toBe('false')
	})

	test('submits the selected theme to /resources/theme-switch when changed and ignores re-clicking the current option', async () => {
		const { submitSpy, submitted } = renderThemeSwitch('system')

		const light = await screen.findByRole('radio', { name: 'Light' })
		fireEvent.click(screen.getByRole('radio', { name: 'System' }))
		expect(submitSpy).not.toHaveBeenCalled()

		fireEvent.click(light)
		await vi.waitFor(() => {
			expect(submitted).toEqual([{ method: 'POST', theme: 'light' }])
		})
	})

	test('supports arrow key navigation inside the radiogroup', async () => {
		const { submitted } = renderThemeSwitch('system')

		const system = await screen.findByRole('radio', { name: 'System' })
		fireEvent.keyDown(system, { key: 'ArrowRight' })

		await vi.waitFor(() => {
			expect(submitted).toEqual([{ method: 'POST', theme: 'light' }])
		})
	})
})
