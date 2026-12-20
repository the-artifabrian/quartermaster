/**
 * @vitest-environment jsdom
 */
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { ResponsiveOverlay } from './responsive-overlay.tsx'

let isSheetViewport = false

function mockSheetMedia(matches: boolean) {
	isSheetViewport = matches
	Object.defineProperty(window, 'matchMedia', {
		writable: true,
		configurable: true,
		value: vi.fn((query: string) => ({
			matches:
				query.includes('width < 40rem') || query.includes('pointer: coarse')
					? isSheetViewport
					: false,
			media: query,
			onchange: null,
			addEventListener: vi.fn(),
			removeEventListener: vi.fn(),
			addListener: vi.fn(),
			removeListener: vi.fn(),
			dispatchEvent: () => true,
		})),
	})
}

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

beforeEach(() => {
	mockSheetMedia(false)
})

afterEach(() => {
	vi.restoreAllMocks()
})

test('trigger mode renders one trigger and opens a Popover on wide viewports', async () => {
	const user = userEvent.setup()
	render(
		<ResponsiveOverlay
			trigger={<button type="button">Pick</button>}
			labelledBy="pick-title"
			title="Pick an item"
		>
			{({ inSheet, close }) => (
				<div>
					<span>{inSheet ? 'sheet-body' : 'popover-body'}</span>
					<button type="button" onClick={close}>
						Done
					</button>
				</div>
			)}
		</ResponsiveOverlay>,
	)

	const triggers = screen.getAllByRole('button', { name: 'Pick' })
	expect(triggers).toHaveLength(1)
	const trigger = triggers[0]!
	expect(trigger).toHaveAttribute('aria-expanded', 'false')

	await user.click(trigger)
	expect(trigger).toHaveAttribute('aria-expanded', 'true')
	expect(screen.getByText('popover-body')).toBeVisible()
	const dialog = screen.getByRole('dialog', { name: 'Pick an item' })
	expect(dialog).toHaveAttribute('data-slot', 'popover-content')
	expect(document.querySelector('[data-bottom-sheet]')).toBeNull()

	await user.click(screen.getByRole('button', { name: 'Done' }))
	expect(trigger).toHaveAttribute('aria-expanded', 'false')
	expect(screen.queryByText('popover-body')).toBeNull()
})

test('trigger mode opens a BottomSheet on phone viewports and keeps aria-expanded true', async () => {
	mockSheetMedia(true)
	const onOpenChange = vi.fn()
	const user = userEvent.setup()
	render(
		<ResponsiveOverlay
			onOpenChange={onOpenChange}
			trigger={<button type="button">Pick</button>}
			labelledBy="pick-sheet-title"
			title="Pick an item"
		>
			{({ inSheet }) => <span>{inSheet ? 'sheet-body' : 'popover-body'}</span>}
		</ResponsiveOverlay>,
	)

	const triggers = screen.getAllByRole('button', { name: 'Pick' })
	expect(triggers).toHaveLength(1)
	const trigger = triggers[0]!

	await user.click(trigger)
	expect(trigger).toHaveAttribute('aria-expanded', 'true')
	const dialog = screen.getByRole('dialog', { name: 'Pick an item' })
	expect(dialog.closest('[data-bottom-sheet]')).not.toBeNull()
	expect(screen.getByText('sheet-body')).toBeVisible()
	expect(document.querySelector('[data-slot="popover-content"]')).toBeNull()

	await user.keyboard('{Escape}')
	expect(onOpenChange).toHaveBeenCalledWith(false)
	expect(trigger).toHaveAttribute('aria-expanded', 'false')
	expect(screen.queryByRole('dialog', { name: 'Pick an item' })).toBeNull()
})

test('reads opensAsSheet at open time so switching viewports works', async () => {
	const user = userEvent.setup()
	render(
		<ResponsiveOverlay
			trigger={<button type="button">Open</button>}
			labelledBy="switch-title"
			title="Switchable"
		>
			{({ inSheet }) => <span>{inSheet ? 'in-sheet' : 'in-popover'}</span>}
		</ResponsiveOverlay>,
	)

	const trigger = screen.getByRole('button', { name: 'Open' })
	await user.click(trigger)
	expect(screen.getByText('in-popover')).toBeVisible()
	await user.keyboard('{Escape}')

	mockSheetMedia(true)
	await user.click(trigger)
	expect(screen.getByText('in-sheet')).toBeVisible()
	expect(screen.getByRole('dialog', { name: 'Switchable' })).toBeVisible()
})

test('alwaysSheet opens BottomSheet even on wide viewports', async () => {
	mockSheetMedia(false)
	const user = userEvent.setup()
	render(
		<ResponsiveOverlay
			alwaysSheet
			trigger={<button type="button">Add</button>}
			labelledBy="always-sheet-title"
			title="Add Meal"
		>
			{({ inSheet }) => <span>{inSheet ? 'sheet-mode' : 'popover-mode'}</span>}
		</ResponsiveOverlay>,
	)

	await user.click(screen.getByRole('button', { name: 'Add' }))
	expect(screen.getByRole('dialog', { name: 'Add Meal' })).toBeVisible()
	expect(screen.getByText('sheet-mode')).toBeVisible()
	expect(document.querySelector('[data-slot="popover-content"]')).toBeNull()
})

test('externally controlled mode anchors popover on wide and opens sheet on phone', async () => {
	function Controlled() {
		const [open, setOpen] = useState(false)
		return (
			<ResponsiveOverlay
				open={open}
				onOpenChange={setOpen}
				anchor={
					<button type="button" onClick={() => setOpen(true)}>
						Action
					</button>
				}
				labelledBy="ext-title"
				title="External"
			>
				{({ inSheet }) => <span>{inSheet ? 'ext-sheet' : 'ext-popover'}</span>}
			</ResponsiveOverlay>
		)
	}

	const user = userEvent.setup()
	render(<Controlled />)
	expect(screen.getAllByRole('button', { name: 'Action' })).toHaveLength(1)

	await user.click(screen.getByRole('button', { name: 'Action' }))
	expect(screen.getByText('ext-popover')).toBeVisible()
	await user.keyboard('{Escape}')

	mockSheetMedia(true)
	await user.click(screen.getByRole('button', { name: 'Action' }))
	expect(screen.getByText('ext-sheet')).toBeVisible()
	expect(screen.getByRole('dialog', { name: 'External' })).toBeVisible()
})

test('keeps BottomSheet mounted to exit when trigger is removed on pick', async () => {
	mockSheetMedia(true)
	function Picker() {
		const [open, setOpen] = useState(false)
		const [picked, setPicked] = useState(false)
		return (
			<>
				{picked ? <span>Linked!</span> : null}
				<ResponsiveOverlay
					open={open}
					onOpenChange={setOpen}
					trigger={
						picked ? undefined : (
							<button type="button" onClick={() => setOpen(true)}>
								Link Recipe
							</button>
						)
					}
					labelledBy="link-title"
					title="Link a Recipe"
				>
					{({ inSheet }) => (
						<button
							type="button"
							onClick={() => {
								setPicked(true)
								setOpen(false)
							}}
						>
							{inSheet ? 'Pick in sheet' : 'Pick in popover'}
						</button>
					)}
				</ResponsiveOverlay>
			</>
		)
	}

	const user = userEvent.setup()
	render(<Picker />)
	await user.click(screen.getByRole('button', { name: 'Link Recipe' }))
	const dialog = screen.getByRole('dialog', { name: 'Link a Recipe' })

	using exit = holdExitAnimations()
	await user.click(screen.getByRole('button', { name: 'Pick in sheet' }))
	expect(screen.getByText('Linked!')).toBeVisible()
	expect(dialog).toBeInTheDocument()
	expect(dialog).toHaveAttribute('data-state', 'closed')
	// Content stays in sheet mode while leaving.
	expect(screen.getByRole('button', { name: 'Pick in sheet' })).toBeVisible()

	await exit.end()
	expect(dialog).not.toBeInTheDocument()
})

test('widePresentation inline renders inline panel on wide and BottomSheet on phone', async () => {
	function InlineCaller() {
		const [open, setOpen] = useState(false)
		return (
			<ResponsiveOverlay
				open={open}
				onOpenChange={setOpen}
				widePresentation="inline"
				trigger={
					<button type="button" onClick={() => setOpen(true)}>
						Add to Plan
					</button>
				}
				labelledBy="inline-title"
				title="Add to Plan"
			>
				{({ inSheet, close }) => (
					<div>
						<span>{inSheet ? 'sheet-panel' : 'inline-panel'}</span>
						<button type="button" onClick={close}>
							Cancel
						</button>
					</div>
				)}
			</ResponsiveOverlay>
		)
	}

	const user = userEvent.setup()
	render(<InlineCaller />)

	await user.click(screen.getByRole('button', { name: 'Add to Plan' }))
	expect(screen.getByText('inline-panel')).toBeVisible()
	expect(document.querySelector('[data-slot="popover-content"]')).toBeNull()
	expect(screen.queryByRole('dialog')).toBeNull()

	await user.click(screen.getByRole('button', { name: 'Cancel' }))
	expect(screen.queryByText('inline-panel')).toBeNull()

	mockSheetMedia(true)
	await user.click(screen.getByRole('button', { name: 'Add to Plan' }))
	expect(screen.getByText('sheet-panel')).toBeVisible()
	expect(screen.getByRole('dialog', { name: 'Add to Plan' })).toBeVisible()
})
