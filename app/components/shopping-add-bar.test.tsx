/**
 * @vitest-environment jsdom
 */
import { render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { useState } from 'react'
import { createRoutesStub } from 'react-router'
import { expect, test, vi } from 'vitest'
import { loaderCache } from '#app/utils/loader-cache.ts'
import { shoppingOutboxManager } from '#app/utils/shopping-outbox-manager.ts'
import { ShoppingAddBar } from './shopping-add-bar.tsx'

function setupOfflineEnv() {
	return {
		async [Symbol.asyncDispose]() {
			await shoppingOutboxManager.clearOnLogout()
			vi.restoreAllMocks()
			Object.defineProperty(navigator, 'onLine', {
				configurable: true,
				get: () => true,
			})
		},
	}
}

function stubServiceWorker() {
	const original = Object.getOwnPropertyDescriptor(navigator, 'serviceWorker')
	const postMessage = vi.fn()
	Object.defineProperty(navigator, 'serviceWorker', {
		configurable: true,
		value: {
			controller: { postMessage },
			ready: new Promise<never>(() => {}),
		},
	})
	return {
		postMessage,
		[Symbol.dispose]() {
			vi.restoreAllMocks()
			vi.unstubAllGlobals()
			if (original) Object.defineProperty(navigator, 'serviceWorker', original)
			else Reflect.deleteProperty(navigator, 'serviceWorker')
		},
	}
}

function invalidationsSent(postMessage: ReturnType<typeof vi.fn>) {
	return postMessage.mock.calls.filter(
		([message]) => message?.type === 'qm-data-invalidate',
	)
}

function renderAddBar() {
	function Page() {
		const [open, setOpen] = useState(true)
		return <ShoppingAddBar open={open} onOpenChange={setOpen} />
	}
	const Stub = createRoutesStub([
		{
			path: '/shopping',
			Component: Page,
			action: async () => ({
				status: 'success',
				item: {
					id: 'item-1',
					name: 'Oat milk',
					quantity: '1',
					unit: 'carton',
					checkVersion: 1,
				},
			}),
		},
	])
	render(<Stub initialEntries={['/shopping']} />)
}

test('undoAdd clears loaderCache without posting qm-data-invalidate when take-back succeeds', async () => {
	using sw = stubServiceWorker()
	const clearSpy = vi.spyOn(loaderCache, 'clear')
	vi.stubGlobal(
		'fetch',
		vi.fn(
			async () =>
				new Response(JSON.stringify({ status: 'deleted' }), {
					status: 200,
					headers: { 'Content-Type': 'application/json' },
				}),
		),
	)

	renderAddBar()

	await userEvent.type(
		await screen.findByPlaceholderText('Add an item…'),
		'Oat milk',
	)
	await userEvent.click(
		screen.getByRole('button', { name: 'Add to Next shop' }),
	)

	const undoButton = await screen.findByRole('button', {
		name: 'Undo adding Oat milk',
	})
	clearSpy.mockClear()
	sw.postMessage.mockClear()

	await userEvent.click(undoButton)

	await waitFor(() =>
		expect(
			screen.queryByRole('button', { name: 'Undo adding Oat milk' }),
		).not.toBeInTheDocument(),
	)
	expect(clearSpy).toHaveBeenCalledTimes(1)
	expect(invalidationsSent(sw.postMessage)).toHaveLength(0)
})

test('undoAdd leaves caches alone when the item changed before take-back', async () => {
	using sw = stubServiceWorker()
	const clearSpy = vi.spyOn(loaderCache, 'clear')
	vi.stubGlobal(
		'fetch',
		vi.fn(
			async () =>
				new Response(JSON.stringify({ status: 'changed' }), {
					status: 200,
					headers: { 'Content-Type': 'application/json' },
				}),
		),
	)

	renderAddBar()

	await userEvent.type(
		await screen.findByPlaceholderText('Add an item…'),
		'Oat milk',
	)
	await userEvent.click(
		screen.getByRole('button', { name: 'Add to Next shop' }),
	)

	const undoButton = await screen.findByRole('button', {
		name: 'Undo adding Oat milk',
	})
	clearSpy.mockClear()
	sw.postMessage.mockClear()

	await userEvent.click(undoButton)

	await screen.findByText('It changed since you added it, so it stays.')
	expect(clearSpy).not.toHaveBeenCalled()
	expect(invalidationsSent(sw.postMessage)).toHaveLength(0)
})

test('resets showQty to false when reopening the sheet', async () => {
	await using _env = setupOfflineEnv()
	function Page() {
		const [open, setOpen] = useState(true)
		return (
			<div>
				<button type="button" onClick={() => setOpen((o) => !o)}>
					Toggle sheet
				</button>
				<ShoppingAddBar open={open} onOpenChange={setOpen} />
			</div>
		)
	}
	const Stub = createRoutesStub([{ path: '/shopping', Component: Page }])
	render(<Stub initialEntries={['/shopping']} />)

	await userEvent.click(
		await screen.findByRole('button', { name: '+ Qty & unit' }),
	)
	expect(screen.getByPlaceholderText('Qty')).toBeVisible()

	await userEvent.click(screen.getByRole('button', { name: 'Close' }))
	await userEvent.click(screen.getByRole('button', { name: 'Toggle sheet' }))

	expect(screen.queryByPlaceholderText('Qty')).toBeNull()
	expect(screen.getByRole('button', { name: '+ Qty & unit' })).toBeVisible()
})

test('disables the voice microphone button while offline', async () => {
	await using _env = setupOfflineEnv()
	Object.defineProperty(navigator, 'onLine', {
		configurable: true,
		get: () => false,
	})
	renderAddBar()

	const mic = await screen.findByRole('button', { name: /Voice input/i })
	expect(mic).toBeDisabled()
})

test('shows "Already sent to Shopping — remove it from the list." when takeBackQueuedAdd returns false', async () => {
	await using _env = setupOfflineEnv()
	await shoppingOutboxManager.setScope({ userId: 'u1', householdId: 'h1' })
	Object.defineProperty(navigator, 'onLine', {
		configurable: true,
		get: () => false,
	})
	vi.spyOn(shoppingOutboxManager, 'takeBackQueuedAdd').mockResolvedValue(false)

	renderAddBar()

	await userEvent.type(
		await screen.findByPlaceholderText('Add an item…'),
		'Lemons',
	)
	await userEvent.click(
		screen.getByRole('button', { name: 'Add to Next shop' }),
	)

	const undoButton = await screen.findByRole('button', {
		name: 'Undo adding Lemons',
	})
	await userEvent.click(undoButton)

	expect(
		await screen.findByText(
			'Already sent to Shopping — remove it from the list.',
		),
	).toBeVisible()
	expect(
		screen.queryByRole('button', { name: 'Undo adding Lemons' }),
	).toBeNull()
})
