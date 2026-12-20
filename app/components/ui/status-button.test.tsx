/**
 * @vitest-environment jsdom
 */
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { StatusButton } from './status-button.tsx'
import { TooltipProvider } from './tooltip.tsx'

afterEach(() => {
	vi.useRealTimers()
})

test('idle state stays enabled with valid inline markup and no status region', () => {
	render(<StatusButton status="idle">Save</StatusButton>)

	const button = screen.getByRole('button', { name: 'Save' })
	expect(button).toBeEnabled()
	expect(button).not.toHaveAttribute('aria-busy')
	expect(screen.queryByRole('status')).not.toBeInTheDocument()
	expect(button.querySelector('div')).toBeNull()
	expect(button.querySelector('button')).toBeNull()
})

test('standard pending state delays spinner and uses only inline elements inside button', async () => {
	vi.useFakeTimers()
	const { rerender } = render(<StatusButton status="idle">Save</StatusButton>)
	rerender(<StatusButton status="pending">Save</StatusButton>)

	expect(screen.queryByRole('status')).not.toBeInTheDocument()

	await act(() => vi.advanceTimersByTimeAsync(399))
	expect(screen.queryByRole('status')).not.toBeInTheDocument()

	await act(() => vi.advanceTimersByTimeAsync(1))
	const status = screen.getByRole('status')
	expect(status.tagName).toBe('SPAN')
	const button = screen.getByRole('button')
	expect(button).toContainElement(status)
	expect(button.querySelector('div')).toBeNull()
})

test('standard success and error states render inline status indicators', () => {
	const { rerender } = render(
		<StatusButton status="success">Save</StatusButton>,
	)

	let status = screen.getByRole('status')
	expect(status.tagName).toBe('SPAN')
	expect(status).toHaveTextContent('success')
	expect(screen.getByRole('button').querySelector('div')).toBeNull()

	rerender(<StatusButton status="error">Save</StatusButton>)
	status = screen.getByRole('status')
	expect(status.tagName).toBe('SPAN')
	expect(status).toHaveTextContent('error')
	expect(screen.getByRole('button').querySelector('div')).toBeNull()
})

test('pendingLabel mode locks immediately, hides label visually after delay, and preserves DOM', async () => {
	vi.useFakeTimers()
	const { rerender } = render(
		<StatusButton status="idle" pendingLabel="Generating shopping list">
			From Plan
		</StatusButton>,
	)
	rerender(
		<StatusButton status="pending" pendingLabel="Generating shopping list">
			From Plan
		</StatusButton>,
	)

	const button = screen.getByRole('button', { name: /from plan/i })
	expect(button).toBeDisabled()
	expect(button).toHaveAttribute('aria-busy', 'true')
	expect(screen.queryByRole('status')).not.toBeInTheDocument()

	await act(() => vi.advanceTimersByTimeAsync(399))
	expect(screen.queryByRole('status')).not.toBeInTheDocument()

	await act(() => vi.advanceTimersByTimeAsync(1))
	const status = screen.getByRole('status')
	expect(status.tagName).toBe('SPAN')
	expect(status).toHaveTextContent('Generating shopping list')
	expect(button).toContainElement(status)
	expect(screen.getByText('From Plan')).toHaveClass('opacity-0')
	expect(button.querySelector('div')).toBeNull()
	expect(button.querySelector('button')).toBeNull()
})

test('pendingLabel mode stays enabled when idle unless explicitly disabled', () => {
	const { rerender } = render(
		<StatusButton status="idle" pendingLabel="Clearing checked items">
			Clear checked
		</StatusButton>,
	)

	const button = screen.getByRole('button', { name: /clear checked/i })
	expect(button).toBeEnabled()
	expect(button).not.toHaveAttribute('aria-busy')
	expect(screen.queryByRole('status')).not.toBeInTheDocument()

	rerender(
		<StatusButton status="idle" disabled pendingLabel="Clearing checked items">
			Clear checked
		</StatusButton>,
	)
	expect(button).toBeDisabled()
	expect(button).not.toHaveAttribute('aria-busy')
})

test('message tooltip wraps the button without nesting a button inside a button', async () => {
	const user = userEvent.setup()
	render(
		<TooltipProvider delayDuration={0}>
			<StatusButton status="error" message="Could not save changes">
				Save
			</StatusButton>
		</TooltipProvider>,
	)

	const button = screen.getByRole('button', { name: /save/i })
	expect(button.querySelector('button')).toBeNull()
	expect(button.querySelector('div')).toBeNull()

	await user.hover(button)
	expect(await screen.findByRole('tooltip')).toHaveTextContent(
		'Could not save changes',
	)
})
