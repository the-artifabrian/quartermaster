/**
 * @vitest-environment jsdom
 */
import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, test, vi } from 'vitest'
import { BottomSheet, computeSheetKeyboardInset } from './bottom-sheet.tsx'

// jsdom runs no CSS transitions. A sheet that is closing waits for its
// animations, so the tests hand it one that finishes when they say so.
function holdExitAnimations() {
	let finish = () => {}
	const finished = new Promise<void>((resolve) => {
		finish = resolve
	})
	Element.prototype.getAnimations = () =>
		[{ finished }] as unknown as Animation[]
	return {
		async end() {
			finish()
			await act(async () => {
				await finished
			})
		},
		[Symbol.dispose]() {
			delete (Element.prototype as Partial<Element>).getAnimations
		},
	}
}

function Sheet({ name, onClose }: { name: string; onClose?: () => void }) {
	const [open, setOpen] = useState(false)
	return (
		<>
			<button type="button" onClick={() => setOpen(true)}>
				Open {name}
			</button>
			<BottomSheet
				open={open}
				onClose={() => {
					onClose?.()
					setOpen(false)
				}}
				labelledBy={`${name}-title`}
				title={name}
			>
				<input aria-label={`${name} field`} />
			</BottomSheet>
		</>
	)
}

test('a closing sheet stays in place until its exit ends, then gives focus back to its trigger', async () => {
	const user = userEvent.setup()
	render(<Sheet name="Add" />)
	const trigger = screen.getByRole('button', { name: 'Open Add' })

	await user.click(trigger)
	const dialog = screen.getByRole('dialog', { name: 'Add' })
	expect(dialog).toHaveAttribute('data-state', 'open')
	expect(dialog).toContainElement(document.activeElement as HTMLElement)

	using exit = holdExitAnimations()
	await user.keyboard('{Escape}')
	expect(dialog).toBeInTheDocument()
	expect(dialog).toHaveAttribute('data-state', 'closed')
	expect(trigger).not.toHaveFocus()

	await exit.end()
	expect(dialog).not.toBeInTheDocument()
	expect(trigger).toHaveFocus()
})

test('opening a sheet again while it leaves keeps it open', async () => {
	const user = userEvent.setup()
	render(<Sheet name="Add" />)
	await user.click(screen.getByRole('button', { name: 'Open Add' }))
	await user.type(screen.getByRole('textbox', { name: 'Add field' }), 'milk')

	using exit = holdExitAnimations()
	await user.keyboard('{Escape}')
	await user.click(screen.getByRole('button', { name: 'Open Add' }))
	await exit.end()

	const dialog = screen.getByRole('dialog', { name: 'Add' })
	expect(dialog).toHaveAttribute('data-state', 'open')
	expect(screen.getByRole('textbox', { name: 'Add field' })).toHaveValue('milk')
})

test('two sheets are never open at once', async () => {
	const user = userEvent.setup()
	const onCloseFirst = vi.fn()
	render(
		<>
			<Sheet name="First" onClose={onCloseFirst} />
			<Sheet name="Second" />
		</>,
	)

	await user.click(screen.getByRole('button', { name: 'Open First' }))
	// A test reaches the other trigger through the backdrop; a person can
	// reach it while the first sheet leaves, or from a keyboard shortcut.
	await act(async () => {
		screen.getByRole('button', { name: 'Open Second' }).click()
	})

	expect(onCloseFirst).toHaveBeenCalledTimes(1)
	expect(screen.queryByRole('dialog', { name: 'First' })).toBeNull()
	const second = screen.getByRole('dialog', { name: 'Second' })
	// The first sheet's exit gives focus to no trigger: it stays in the sheet
	// that is open.
	expect(within(second).getByRole('button', { name: 'Close' })).toHaveFocus()
})

test('Escape closes only the open sheet, not one that is still leaving', async () => {
	const user = userEvent.setup()
	const onCloseFirst = vi.fn()
	const onCloseSecond = vi.fn()
	render(
		<>
			<Sheet name="First" onClose={onCloseFirst} />
			<Sheet name="Second" onClose={onCloseSecond} />
		</>,
	)

	await user.click(screen.getByRole('button', { name: 'Open First' }))
	using exit = holdExitAnimations()
	await user.keyboard('{Escape}')
	await act(async () => {
		screen.getByRole('button', { name: 'Open Second' }).click()
	})
	await user.keyboard('{Escape}')
	await exit.end()

	expect(onCloseFirst).toHaveBeenCalledTimes(1)
	expect(onCloseSecond).toHaveBeenCalledTimes(1)
	expect(screen.queryByRole('dialog')).toBeNull()
})

describe('computeSheetKeyboardInset', () => {
	test('returns 0 inset and innerHeight when visualViewport is null or undefined', () => {
		expect(computeSheetKeyboardInset(844, null)).toEqual({
			keyboardInset: 0,
			visibleHeight: 844,
		})
		expect(computeSheetKeyboardInset(844, undefined)).toEqual({
			keyboardInset: 0,
			visibleHeight: 844,
		})
	})

	test('returns 0 inset when the keyboard is closed', () => {
		expect(
			computeSheetKeyboardInset(844, { height: 844, offsetTop: 0 }),
		).toEqual({ keyboardInset: 0, visibleHeight: 844 })
	})

	test('ignores Safari address-bar / toolbar jitter at or below 150px', () => {
		expect(
			computeSheetKeyboardInset(844, { height: 780, offsetTop: 0 }),
		).toEqual({ keyboardInset: 0, visibleHeight: 780 })
		expect(
			computeSheetKeyboardInset(844, { height: 694, offsetTop: 0 }),
		).toEqual({ keyboardInset: 0, visibleHeight: 694 })
	})

	test('returns the inset once it exceeds 150px', () => {
		expect(
			computeSheetKeyboardInset(844, { height: 693, offsetTop: 0 }),
		).toEqual({ keyboardInset: 151, visibleHeight: 693 })
	})

	test('ignores pinch-zoomed viewports when scale differs from 1', () => {
		expect(
			computeSheetKeyboardInset(844, { height: 422, offsetTop: 50, scale: 2 }),
		).toEqual({ keyboardInset: 0, visibleHeight: 844 })
		expect(
			computeSheetKeyboardInset(844, { height: 500, offsetTop: 0, scale: 1.5 }),
		).toEqual({ keyboardInset: 0, visibleHeight: 844 })
		expect(
			computeSheetKeyboardInset(844, { height: 500, offsetTop: 0, scale: 0.9 }),
		).toEqual({ keyboardInset: 0, visibleHeight: 844 })
		expect(
			computeSheetKeyboardInset(844, {
				height: 500,
				offsetTop: 0,
				scale: Number.NaN,
			}),
		).toEqual({ keyboardInset: 0, visibleHeight: 844 })
		// Tiny floating-point drift near 1.0 still counts as unzoomed.
		expect(
			computeSheetKeyboardInset(844, {
				height: 500,
				offsetTop: 0,
				scale: 1.005,
			}),
		).toEqual({ keyboardInset: 344, visibleHeight: 500 })
	})

	test('computes inset for an open iOS keyboard with offsetTop 0', () => {
		expect(
			computeSheetKeyboardInset(844, { height: 500, offsetTop: 0 }),
		).toEqual({ keyboardInset: 344, visibleHeight: 500 })
	})

	test('accounts for a positive visualViewport offsetTop when scrolled', () => {
		expect(
			computeSheetKeyboardInset(844, { height: 420, offsetTop: 100 }),
		).toEqual({ keyboardInset: 324, visibleHeight: 420 })
	})

	test('keeps keyboard open when positive offsetTop pushes rawInset below threshold', () => {
		// Portrait: innerHeight - height = 344 (> 150), rawInset = 124 (<= 150).
		expect(
			computeSheetKeyboardInset(844, { height: 500, offsetTop: 220 }),
		).toEqual({ keyboardInset: 124, visibleHeight: 500 })
		// Landscape: innerHeight - height = 210 (> 150), rawInset = 130 (<= 150).
		expect(
			computeSheetKeyboardInset(390, { height: 180, offsetTop: 80 }),
		).toEqual({ keyboardInset: 130, visibleHeight: 180 })
		// Overscrolled past remaining height clamps inset to 0 without losing visibleHeight.
		expect(
			computeSheetKeyboardInset(844, { height: 500, offsetTop: 360 }),
		).toEqual({ keyboardInset: 0, visibleHeight: 500 })
	})

	test('rounds fractional pixel measurements to integers', () => {
		expect(
			computeSheetKeyboardInset(844, { height: 500.4, offsetTop: 10.2 }),
		).toEqual({ keyboardInset: 333, visibleHeight: 500 })
	})

	test('clamps negative rawInset to 0 when visualViewport exceeds innerHeight', () => {
		expect(
			computeSheetKeyboardInset(844, { height: 900, offsetTop: 20 }),
		).toEqual({ keyboardInset: 0, visibleHeight: 900 })
	})

	test('does not fabricate a keyboard inset from a negative offsetTop', () => {
		expect(
			computeSheetKeyboardInset(844, { height: 844, offsetTop: -120 }),
		).toEqual({ keyboardInset: 0, visibleHeight: 844 })
	})

	test('handles NaN, Infinity, and non-positive values safely', () => {
		expect(
			computeSheetKeyboardInset(Number.NaN, { height: 500, offsetTop: 0 }),
		).toEqual({ keyboardInset: 0, visibleHeight: 0 })
		expect(
			computeSheetKeyboardInset(844, { height: Number.NaN, offsetTop: 0 }),
		).toEqual({ keyboardInset: 0, visibleHeight: 844 })
		expect(
			computeSheetKeyboardInset(844, {
				height: 500,
				offsetTop: Number.POSITIVE_INFINITY,
			}),
		).toEqual({ keyboardInset: 0, visibleHeight: 844 })
		expect(
			computeSheetKeyboardInset(844, { height: -10, offsetTop: 0 }),
		).toEqual({ keyboardInset: 0, visibleHeight: 844 })
	})
})

test('footer renders as a pinned bar outside the scroll body and keeps the focus trap intact', async () => {
	const user = userEvent.setup()
	render(
		<BottomSheet
			open
			onClose={() => {}}
			labelledBy="footer-sheet-title"
			title="Add"
			footer={
				<form>
					<input aria-label="Item name" />
					<button type="submit">Add item</button>
				</form>
			}
		>
			<p>Scrollable content</p>
		</BottomSheet>,
	)
	const dialog = screen.getByRole('dialog', { name: 'Add' })
	const body = dialog.querySelector('[data-bottom-sheet-body]')!
	const footer = dialog.querySelector('[data-bottom-sheet-footer]')!
	expect(body).toContainElement(screen.getByText('Scrollable content'))
	expect(footer).toContainElement(
		screen.getByRole('textbox', { name: 'Item name' }),
	)
	expect(body).not.toContainElement(
		screen.getByRole('textbox', { name: 'Item name' }),
	)

	const close = within(dialog).getByRole('button', { name: 'Close' })
	const submit = within(dialog).getByRole('button', { name: 'Add item' })
	expect(close).toHaveFocus()
	await user.keyboard('{Shift>}{Tab}{/Shift}')
	expect(submit).toHaveFocus()
	await user.keyboard('{Tab}')
	expect(close).toHaveFocus()
})

test('omits the scroll body element when only a footer is provided', () => {
	render(
		<BottomSheet
			open
			onClose={() => {}}
			labelledBy="compact-footer-title"
			title="Add Staple"
			footer={<input aria-label="Staple name" />}
		/>,
	)
	const dialog = screen.getByRole('dialog', { name: 'Add Staple' })
	expect(dialog.querySelector('[data-bottom-sheet-body]')).toBeNull()
	const footer = dialog.querySelector('[data-bottom-sheet-footer]')!
	expect(footer).not.toBeNull()
	expect(footer.className).not.toContain('max-h-[60%]')
})

test('dismissible={false} blocks Escape, backdrop click, and Close', async () => {
	const user = userEvent.setup()
	const onClose = vi.fn()
	render(
		<BottomSheet
			open
			dismissible={false}
			onClose={onClose}
			labelledBy="locked-sheet-title"
			title="Saving"
		>
			<p>Working…</p>
		</BottomSheet>,
	)
	const dialog = screen.getByRole('dialog', { name: 'Saving' })
	const close = within(dialog).getByRole('button', { name: 'Close' })
	const backdrop = document.querySelector('[data-bottom-sheet-backdrop]')!

	expect(close).toBeDisabled()
	await user.keyboard('{Escape}')
	await user.click(backdrop)
	await user.click(close)
	expect(onClose).not.toHaveBeenCalled()
})

test('tracks visualViewport on phone sheets, lifts panel above keyboard, and collapses footer safe-bottom padding', () => {
	const originalMatchMedia = window.matchMedia
	const originalInnerHeight = window.innerHeight
	const originalVisualViewport = window.visualViewport
	const listeners = new Map<string, Set<() => void>>()
	const mockViewport = {
		height: 844,
		offsetTop: 0,
		scale: 1,
		addEventListener(type: string, cb: () => void) {
			if (!listeners.has(type)) listeners.set(type, new Set())
			listeners.get(type)!.add(cb)
		},
		removeEventListener(type: string, cb: () => void) {
			listeners.get(type)?.delete(cb)
		},
	}
	const emit = (type: string) => {
		for (const cb of listeners.get(type) ?? []) cb()
	}

	Object.defineProperty(window, 'innerHeight', {
		configurable: true,
		value: 844,
	})
	Object.defineProperty(window, 'visualViewport', {
		configurable: true,
		value: mockViewport,
	})
	window.matchMedia = vi.fn().mockReturnValue({ matches: true })

	try {
		const { unmount } = render(
			<BottomSheet
				open
				onClose={() => {}}
				labelledBy="kb-sheet-title"
				title="Add"
				footer={<input aria-label="Name" />}
			/>,
		)
		const panel = screen.getByRole('dialog', { name: 'Add' })
		const footer = panel.querySelector('[data-bottom-sheet-footer]')!
		expect(panel.style.bottom).toBe('')
		expect(panel.style.getPropertyValue('--sheet-viewport-h')).toBe('844px')
		expect(footer.className).toContain('pb-[calc(1rem+var(--safe-bottom))]')

		// Keyboard opens (shrinks visualViewport height to 500px).
		// Positioning uses CSS custom property --sheet-kb-inset rather than inline style.bottom.
		act(() => {
			mockViewport.height = 500
			emit('resize')
		})
		expect(panel.style.bottom).toBe('')
		expect(panel.style.getPropertyValue('--sheet-kb-inset')).toBe('344px')
		expect(panel.style.getPropertyValue('--sheet-viewport-h')).toBe('500px')
		expect(footer.className).not.toContain('var(--safe-bottom)')

		// Scroll updates visualViewport offsetTop.
		act(() => {
			mockViewport.offsetTop = 44
			emit('scroll')
		})
		expect(panel.style.bottom).toBe('')
		expect(panel.style.getPropertyValue('--sheet-kb-inset')).toBe('300px')
		expect(panel.style.getPropertyValue('--sheet-viewport-h')).toBe('500px')

		// Pinch-zoom drops keyboard inset so zooming never lifts the sheet.
		act(() => {
			mockViewport.scale = 1.5
			emit('resize')
		})
		expect(panel.style.bottom).toBe('')
		expect(panel.style.getPropertyValue('--sheet-kb-inset')).toBe('')
		expect(panel.style.getPropertyValue('--sheet-viewport-h')).toBe('844px')
		expect(footer.className).toContain('pb-[calc(1rem+var(--safe-bottom))]')

		unmount()
		expect(listeners.get('resize')?.size ?? 0).toBe(0)
		expect(listeners.get('scroll')?.size ?? 0).toBe(0)
	} finally {
		window.matchMedia = originalMatchMedia
		Object.defineProperty(window, 'innerHeight', {
			configurable: true,
			value: originalInnerHeight,
		})
		Object.defineProperty(window, 'visualViewport', {
			configurable: true,
			value: originalVisualViewport,
		})
	}
})

test('does not set bottom, --sheet-kb-inset, or --sheet-viewport-h in centered dialog mode', () => {
	const originalMatchMedia = window.matchMedia
	const originalInnerHeight = window.innerHeight
	const originalVisualViewport = window.visualViewport
	const mockViewport = {
		height: 500,
		offsetTop: 0,
		scale: 1,
		addEventListener: vi.fn(),
		removeEventListener: vi.fn(),
	}

	Object.defineProperty(window, 'innerHeight', {
		configurable: true,
		value: 844,
	})
	Object.defineProperty(window, 'visualViewport', {
		configurable: true,
		value: mockViewport,
	})
	window.matchMedia = vi.fn().mockReturnValue({ matches: false })

	try {
		render(
			<BottomSheet
				open
				onClose={() => {}}
				labelledBy="dialog-mode-title"
				title="Dialog"
				footer={<input aria-label="Name" />}
			/>,
		)
		const panel = screen.getByRole('dialog', { name: 'Dialog' })
		expect(panel.style.bottom).toBe('')
		expect(panel.style.getPropertyValue('--sheet-kb-inset')).toBe('')
		expect(panel.style.getPropertyValue('--sheet-viewport-h')).toBe('')
	} finally {
		window.matchMedia = originalMatchMedia
		Object.defineProperty(window, 'innerHeight', {
			configurable: true,
			value: originalInnerHeight,
		})
		Object.defineProperty(window, 'visualViewport', {
			configurable: true,
			value: originalVisualViewport,
		})
	}
})
