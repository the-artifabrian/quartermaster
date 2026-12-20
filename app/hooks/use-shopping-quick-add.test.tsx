/**
 * @vitest-environment jsdom
 */
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { createRoutesStub } from 'react-router'
import { toast } from 'sonner'
import { beforeEach, expect, test, vi } from 'vitest'
import { type TranscribedItem } from '#app/hooks/use-speech-to-text.ts'
import { NEXT_SHOP } from '#app/utils/shopping-horizon.ts'
import { useShoppingQuickAdd } from './use-shopping-quick-add.ts'

// Failure list:
// 1. Single-item add success clears name/quantity/unit/warningDismissed, calls onItemAdded, focuses inputRef.
// 2. Single-item add warning preserves fields, keeps warningDismissed, does not call onItemAdded.
// 3. resetForm() clears name/quantity/unit/warningDismissed.
// 4. bulk-add success toasts singular/plural item counts and triggers revalidation.
// 5. bulk-add error toasts result.message and skips success toast when addedCount is absent/0.
// 6. bulk-add moveItemIds toasts singular/plural "already in Later" with "Move to Next shop" submitting move-items.
// 7. Speech single item without qty/unit populates name only, skips onShowQuantity, toasts Heard, focuses input.
// 8. Speech single item with qty or unit populates all three, calls onShowQuantity, toasts Heard, focuses input.
// 9. Speech single item with null transcription populates fields and focuses input without Heard toast.
// 10. Speech multiple items submits bulk-add, calls onVoiceItemsAdded, truncates transcription > 60 chars with ….
// 11. Speech with 0 items does not submit bulk-add, call onVoiceItemsAdded, or toast.
// 12. Speech error forwards message to toast.error.

let capturedSpeechOptions: {
	onResult: (items: TranscribedItem[], transcription: string | null) => void
	onError?: (message: string) => void
} | null = null

vi.mock('#app/hooks/use-speech-to-text.ts', () => ({
	useSpeechToText: (options: {
		onResult: (items: TranscribedItem[], transcription: string | null) => void
		onError?: (message: string) => void
	}) => {
		capturedSpeechOptions = options
		return {
			isRecording: false,
			isTranscribing: false,
			startRecording: vi.fn(),
			stopRecording: vi.fn(),
		}
	},
}))

vi.mock('#app/utils/household-client.tsx', () => ({
	getHouseholdClientId: () => 'client-test-id',
}))

vi.mock('sonner', () => ({
	toast: {
		info: vi.fn(),
		success: vi.fn(),
		error: vi.fn(),
	},
}))

function createHarness({
	onAction,
	onLoad,
	onItemAdded,
	onShowQuantity,
	onVoiceItemsAdded,
}: {
	onAction?: (formData: FormData) => unknown
	onLoad?: () => unknown
	onItemAdded?: (data: Record<string, unknown>) => void
	onShowQuantity?: () => void
	onVoiceItemsAdded?: (names: string[]) => void
}) {
	const submitted: Array<Record<string, string>> = []
	let loaderCalls = 0

	function Probe() {
		const quickAdd = useShoppingQuickAdd({
			onItemAdded,
			onShowQuantity,
			onVoiceItemsAdded,
		})
		const [showQtyCount, setShowQtyCount] = useState(0)
		return (
			<div>
				<quickAdd.addFetcher.Form method="POST">
					<input type="hidden" name="intent" value="add" />
					<input type="hidden" name="horizon" value={NEXT_SHOP} />
					<input
						ref={quickAdd.inputRef}
						aria-label="Name"
						name="name"
						value={quickAdd.name}
						onChange={(e) => quickAdd.setName(e.target.value)}
					/>
					<input
						aria-label="Quantity"
						name="quantity"
						value={quickAdd.quantity}
						onChange={(e) => quickAdd.setQuantity(e.target.value)}
					/>
					<input
						aria-label="Unit"
						name="unit"
						value={quickAdd.unit}
						onChange={(e) => quickAdd.setUnit(e.target.value)}
					/>
					<button type="submit">Add</button>
				</quickAdd.addFetcher.Form>
				<button
					type="button"
					onClick={() => quickAdd.setWarningDismissed(true)}
				>
					Dismiss warning
				</button>
				<button type="button" onClick={() => quickAdd.resetForm()}>
					Reset form
				</button>
				<button
					type="button"
					onClick={() => setShowQtyCount((count) => count + 1)}
				>
					Tick
				</button>
				<p data-testid="warning-dismissed">
					{String(quickAdd.warningDismissed)}
				</p>
				<p data-testid="fetcher-state">{quickAdd.addFetcher.state}</p>
				<p data-testid="tick">{showQtyCount}</p>
			</div>
		)
	}

	const Stub = createRoutesStub([
		{
			path: '/',
			Component: Probe,
			HydrateFallback: () => <p>Loading</p>,
			loader: () => {
				loaderCalls += 1
				return onLoad?.() ?? { ok: true }
			},
			action: async ({ request }) => {
				const formData = await request.formData()
				const record: Record<string, string> = {}
				for (const [key, value] of formData.entries()) {
					record[key] = String(value)
				}
				submitted.push(record)
				return onAction?.(formData) ?? { status: 'success' }
			},
		},
	])

	render(<Stub initialEntries={['/']} />)
	return {
		submitted,
		getLoaderCalls: () => loaderCalls,
	}
}

beforeEach(() => {
	vi.clearAllMocks()
	capturedSpeechOptions = null
})

test('single-item add success resets fields and warningDismissed, calls onItemAdded, and focuses input', async () => {
	const user = userEvent.setup()
	const onItemAdded = vi.fn()
	const item = {
		id: 'item-1',
		name: 'Milk',
		quantity: '2',
		unit: 'L',
		checkVersion: 1,
	}
	createHarness({
		onAction: () => ({ status: 'success', item }),
		onItemAdded,
	})

	const nameInput = await screen.findByLabelText('Name')
	const qtyInput = screen.getByLabelText('Quantity')
	const unitInput = screen.getByLabelText('Unit')

	await user.type(nameInput, 'Milk')
	await user.type(qtyInput, '2')
	await user.type(unitInput, 'L')
	await user.click(screen.getByRole('button', { name: 'Dismiss warning' }))
	expect(screen.getByTestId('warning-dismissed')).toHaveTextContent('true')

	await user.click(screen.getByRole('button', { name: 'Add' }))

	await waitFor(() => {
		expect(nameInput).toHaveValue('')
	})
	expect(qtyInput).toHaveValue('')
	expect(unitInput).toHaveValue('')
	expect(screen.getByTestId('warning-dismissed')).toHaveTextContent('false')
	expect(onItemAdded).toHaveBeenCalledTimes(1)
	expect(onItemAdded).toHaveBeenCalledWith({ status: 'success', item })
	expect(nameInput).toHaveFocus()
})

test('single-item add warning preserves fields and warningDismissed and skips onItemAdded', async () => {
	const user = userEvent.setup()
	const onItemAdded = vi.fn()
	createHarness({
		onAction: () => ({
			status: 'warning',
			warningType: 'already_on_list',
			existingName: 'Milk',
		}),
		onItemAdded,
	})

	const nameInput = await screen.findByLabelText('Name')
	const qtyInput = screen.getByLabelText('Quantity')
	const unitInput = screen.getByLabelText('Unit')

	await user.type(nameInput, 'Milk')
	await user.type(qtyInput, '2')
	await user.type(unitInput, 'L')
	await user.click(screen.getByRole('button', { name: 'Dismiss warning' }))
	await user.click(screen.getByRole('button', { name: 'Add' }))

	await waitFor(() => {
		expect(screen.getByTestId('fetcher-state')).toHaveTextContent('idle')
	})
	expect(nameInput).toHaveValue('Milk')
	expect(qtyInput).toHaveValue('2')
	expect(unitInput).toHaveValue('L')
	expect(screen.getByTestId('warning-dismissed')).toHaveTextContent('true')
	expect(onItemAdded).not.toHaveBeenCalled()
})

test('resetForm clears fields and warningDismissed', async () => {
	const user = userEvent.setup()
	createHarness({})

	const nameInput = await screen.findByLabelText('Name')
	const qtyInput = screen.getByLabelText('Quantity')
	const unitInput = screen.getByLabelText('Unit')

	await user.type(nameInput, 'Eggs')
	await user.type(qtyInput, '6')
	await user.type(unitInput, 'pcs')
	await user.click(screen.getByRole('button', { name: 'Dismiss warning' }))
	expect(screen.getByTestId('warning-dismissed')).toHaveTextContent('true')

	await user.click(screen.getByRole('button', { name: 'Reset form' }))

	expect(nameInput).toHaveValue('')
	expect(qtyInput).toHaveValue('')
	expect(unitInput).toHaveValue('')
	expect(screen.getByTestId('warning-dismissed')).toHaveTextContent('false')
})

test('bulk-add success toasts singular and plural counts and revalidates', async () => {
	let response: Record<string, unknown> = { addedCount: 1 }
	const { getLoaderCalls } = createHarness({
		onAction: () => response,
	})
	await screen.findByLabelText('Name')
	const callsBefore = getLoaderCalls()

	await act(async () => {
		capturedSpeechOptions!.onResult(
			[
				{ name: 'Milk', quantity: '', unit: '' },
				{ name: 'Bread', quantity: '', unit: '' },
			],
			'Milk and bread',
		)
	})

	await waitFor(() => {
		expect(toast.success).toHaveBeenCalledWith('Added 1 item')
	})
	expect(getLoaderCalls()).toBeGreaterThan(callsBefore)

	response = { addedCount: 3 }
	await act(async () => {
		capturedSpeechOptions!.onResult(
			[
				{ name: 'Apples', quantity: '', unit: '' },
				{ name: 'Oranges', quantity: '', unit: '' },
				{ name: 'Bananas', quantity: '', unit: '' },
			],
			null,
		)
	})

	await waitFor(() => {
		expect(toast.success).toHaveBeenCalledWith('Added 3 items')
	})
})

test('bulk-add error toasts message and skips success toast when addedCount is missing', async () => {
	createHarness({
		onAction: () => ({ status: 'error', message: 'Too many items' }),
	})
	await screen.findByLabelText('Name')

	await act(async () => {
		capturedSpeechOptions!.onResult(
			[
				{ name: 'Milk', quantity: '', unit: '' },
				{ name: 'Bread', quantity: '', unit: '' },
			],
			null,
		)
	})

	await waitFor(() => {
		expect(toast.error).toHaveBeenCalledWith('Too many items')
	})
	expect(toast.success).not.toHaveBeenCalled()
})

test('bulk-add moveItemIds toasts singular/plural and Move to Next shop submits move-items', async () => {
	let response: Record<string, unknown> = { moveItemIds: ['later-1'] }
	const { submitted } = createHarness({
		onAction: (fd) =>
			fd.get('intent') === 'move-items' ? { status: 'success' } : response,
	})
	await screen.findByLabelText('Name')

	await act(async () => {
		capturedSpeechOptions!.onResult(
			[
				{ name: 'Milk', quantity: '', unit: '' },
				{ name: 'Bread', quantity: '', unit: '' },
			],
			null,
		)
	})

	await waitFor(() => {
		expect(toast.info).toHaveBeenCalledWith(
			'1 item is already in Later',
			expect.objectContaining({
				action: expect.objectContaining({ label: 'Move to Next shop' }),
			}),
		)
	})

	const singularCall = vi.mocked(toast.info).mock.calls[0]!
	const action = (
		singularCall[1] as { action: { label: string; onClick: () => void } }
	).action
	await act(async () => {
		action.onClick()
	})

	await waitFor(() => {
		expect(submitted).toContainEqual({
			originClientId: 'client-test-id',
			intent: 'move-items',
			itemIds: JSON.stringify(['later-1']),
			horizon: NEXT_SHOP,
		})
	})

	vi.mocked(toast.info).mockClear()
	response = { moveItemIds: ['later-2', 'later-3'] }
	await act(async () => {
		capturedSpeechOptions!.onResult(
			[
				{ name: 'Flour', quantity: '', unit: '' },
				{ name: 'Sugar', quantity: '', unit: '' },
			],
			null,
		)
	})

	await waitFor(() => {
		expect(toast.info).toHaveBeenCalledWith(
			'2 items are already in Later',
			expect.objectContaining({
				action: expect.objectContaining({ label: 'Move to Next shop' }),
			}),
		)
	})
})

test('speech single item without qty/unit populates name, skips onShowQuantity, toasts Heard, focuses input', async () => {
	const onShowQuantity = vi.fn()
	const { submitted } = createHarness({ onShowQuantity })
	const nameInput = await screen.findByLabelText('Name')
	const qtyInput = screen.getByLabelText('Quantity')
	const unitInput = screen.getByLabelText('Unit')

	await act(async () => {
		capturedSpeechOptions!.onResult(
			[{ name: 'Butter', quantity: '', unit: '' }],
			'Butter',
		)
	})

	expect(nameInput).toHaveValue('Butter')
	expect(qtyInput).toHaveValue('')
	expect(unitInput).toHaveValue('')
	expect(onShowQuantity).not.toHaveBeenCalled()
	expect(toast.info).toHaveBeenCalledWith('Heard: "Butter"')
	expect(nameInput).toHaveFocus()
	expect(submitted).toHaveLength(0)
})

test('speech single item with qty or unit populates fields, calls onShowQuantity, toasts Heard, focuses input', async () => {
	const onShowQuantity = vi.fn()
	createHarness({ onShowQuantity })
	const nameInput = await screen.findByLabelText('Name')
	const qtyInput = screen.getByLabelText('Quantity')
	const unitInput = screen.getByLabelText('Unit')

	await act(async () => {
		capturedSpeechOptions!.onResult(
			[{ name: 'Flour', quantity: '500', unit: 'g' }],
			'500 grams of flour',
		)
	})

	expect(nameInput).toHaveValue('Flour')
	expect(qtyInput).toHaveValue('500')
	expect(unitInput).toHaveValue('g')
	expect(onShowQuantity).toHaveBeenCalledTimes(1)
	expect(toast.info).toHaveBeenCalledWith('Heard: "500 grams of flour"')
	expect(nameInput).toHaveFocus()

	onShowQuantity.mockClear()
	await act(async () => {
		capturedSpeechOptions!.onResult(
			[{ name: 'Parsley', quantity: '', unit: 'bunch' }],
			null,
		)
	})

	expect(nameInput).toHaveValue('Parsley')
	expect(qtyInput).toHaveValue('')
	expect(unitInput).toHaveValue('bunch')
	expect(onShowQuantity).toHaveBeenCalledTimes(1)
})

test('speech single item with null transcription skips Heard toast', async () => {
	createHarness({})
	const nameInput = await screen.findByLabelText('Name')

	await act(async () => {
		capturedSpeechOptions!.onResult(
			[{ name: 'Salt', quantity: '', unit: '' }],
			null,
		)
	})

	expect(nameInput).toHaveValue('Salt')
	expect(toast.info).not.toHaveBeenCalled()
	expect(nameInput).toHaveFocus()
})

test('speech multiple items submits bulk-add, calls onVoiceItemsAdded, and truncates long transcriptions at 60 chars', async () => {
	const onVoiceItemsAdded = vi.fn()
	const { submitted } = createHarness({
		onAction: () => ({ addedCount: 2 }),
		onVoiceItemsAdded,
	})
	await screen.findByLabelText('Name')

	const items: TranscribedItem[] = [
		{ name: 'Milk', quantity: '1', unit: 'L' },
		{ name: 'Bread', quantity: '', unit: '' },
	]
	const longText = 'a'.repeat(65)

	await act(async () => {
		capturedSpeechOptions!.onResult(items, longText)
	})

	await waitFor(() => {
		expect(submitted).toContainEqual({
			originClientId: 'client-test-id',
			intent: 'bulk-add',
			items: JSON.stringify(items),
			horizon: NEXT_SHOP,
		})
	})
	expect(onVoiceItemsAdded).toHaveBeenCalledWith(['Milk', 'Bread'])
	expect(toast.info).toHaveBeenCalledWith(`Heard: "${'a'.repeat(60)}…"`)

	vi.mocked(toast.info).mockClear()
	const exactText = 'b'.repeat(60)
	await act(async () => {
		capturedSpeechOptions!.onResult(items, exactText)
	})
	expect(toast.info).toHaveBeenCalledWith(`Heard: "${exactText}"`)
})

test('speech with 0 items does not submit bulk-add, call onVoiceItemsAdded, or toast', async () => {
	const onVoiceItemsAdded = vi.fn()
	const { submitted } = createHarness({ onVoiceItemsAdded })
	await screen.findByLabelText('Name')

	await act(async () => {
		capturedSpeechOptions!.onResult([], 'um nothing')
	})

	expect(submitted).toHaveLength(0)
	expect(onVoiceItemsAdded).not.toHaveBeenCalled()
	expect(toast.info).not.toHaveBeenCalled()
})

test('speech error forwards message to toast.error', async () => {
	createHarness({})
	await screen.findByLabelText('Name')

	capturedSpeechOptions!.onError?.('Mic unavailable')

	expect(toast.error).toHaveBeenCalledWith('Mic unavailable')
})
