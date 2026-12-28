/**
 * @vitest-environment jsdom
 */
import { render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { createRoutesStub, useLoaderData } from 'react-router'
import { expect, test, vi } from 'vitest'
import { shoppingOutboxManager } from '#app/utils/shopping-outbox-manager.ts'
import { ActiveStaples } from './active-staples.tsx'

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

const largeStapleList = [
	{ id: 'rice', displayName: 'Brown rice', onShoppingList: false },
	// Already waiting in Next shop, so its row says so without being tapped.
	{ id: 'salt', displayName: 'Salt', onShoppingList: true },
	{ id: 'apples', displayName: 'Apples', onShoppingList: false },
	{ id: 'beans', displayName: 'Beans', onShoppingList: false },
	{ id: 'coffee', displayName: 'Coffee', onShoppingList: false },
	{ id: 'eggs', displayName: 'Eggs', onShoppingList: false },
	{ id: 'flour', displayName: 'Flour', onShoppingList: false },
	{ id: 'garlic', displayName: 'Garlic', onShoppingList: false },
	{ id: 'milk', displayName: 'Milk', onShoppingList: false },
	{ id: 'oats', displayName: 'Oats', onShoppingList: false },
	{ id: 'oil', displayName: 'Olive oil', onShoppingList: false },
	{ id: 'pasta', displayName: 'Pasta', onShoppingList: false },
	{ id: 'pepper', displayName: 'Pepper', onShoppingList: false },
	{ id: 'tea', displayName: 'Tea', onShoppingList: false },
]

function renderStaples() {
	const Stub = createRoutesStub([
		{
			path: '/',
			Component: () => <ActiveStaples staples={largeStapleList} />,
			action: async () => ({ status: 'success' }),
		},
	])
	render(<Stub initialEntries={['/']} />)
}

test('the list is one alphabetical set of usual items, searchable', async () => {
	renderStaples()
	const user = userEvent.setup()

	const list = screen.getByRole('list', { name: 'Staples' })
	expect(within(list).getAllByRole('listitem')).toHaveLength(14)
	expect(within(list).getAllByRole('listitem')[0]).toHaveTextContent('Apples')
	// Each row carries its own action and its own state.
	expect(
		within(list).getByRole('button', { name: 'Need, Apples' }),
	).toBeVisible()
	expect(
		within(list).getByRole('button', { name: 'On list, Salt' }),
	).toHaveTextContent('On list')

	const search = screen.getByRole('searchbox', { name: 'Search Staples' })
	// The title's +. The search row's own + shows only while the row is
	// pinned, through CSS, which jsdom does not apply; the e2e tests check
	// that one + at a time is reachable.
	const titleAdd = () =>
		screen.getAllByRole('button', { name: 'Add Staple' })[0]!
	const addButton = titleAdd()
	expect(search).toBeVisible()
	expect(screen.queryByRole('textbox', { name: 'Add a Staple' })).toBeNull()
	await user.click(addButton)
	const addInput = screen.getByRole('textbox', { name: 'Add a Staple' })
	expect(addInput).toBeVisible()
	expect(addInput).toHaveAttribute('placeholder', 'Staple name')
	expect(screen.queryByRole('searchbox', { name: 'Search Staples' })).toBeNull()
	await user.keyboard('{Escape}')
	await waitFor(() => expect(titleAdd()).toHaveFocus())

	const restoredSearch = screen.getByRole('searchbox', {
		name: 'Search Staples',
	})
	await user.type(restoredSearch, 'rice')
	expect(
		within(screen.getByRole('list', { name: 'Staples' })).getAllByRole(
			'listitem',
		),
	).toHaveLength(1)
	expect(screen.getByText('Brown rice')).toBeVisible()
	expect(screen.queryByText('Apples')).toBeNull()

	await user.clear(restoredSearch)
	await user.type(restoredSearch, 'something missing')
	expect(
		screen.getByRole('heading', { name: 'No Staples found' }),
	).toBeVisible()
	await user.click(screen.getByRole('button', { name: 'Clear search' }))
	expect(screen.getByText('Brown rice')).toBeVisible()
})

test('adding says so on the row itself, holds focus, and keeps the row in place', async () => {
	let staples = largeStapleList
	let finishAction: (() => void) | undefined
	const actionCanFinish = new Promise<void>((resolve) => {
		finishAction = resolve
	})
	function TestRoute() {
		const loaderData = useLoaderData() as { staples: typeof largeStapleList }
		return <ActiveStaples staples={loaderData.staples} />
	}
	const Stub = createRoutesStub([
		{
			path: '/',
			Component: TestRoute,
			HydrateFallback: () => null,
			loader: () => ({ staples }),
			action: async ({ request }) => {
				const formData = await request.formData()
				await actionCanFinish
				staples = staples.map((staple) =>
					staple.id === formData.get('itemId')
						? { ...staple, onShoppingList: true }
						: staple,
				)
				return {
					status: 'success',
					action: 'add-staple-to-shop',
					message: 'Apples was added to Next shop.',
				}
			},
		},
	])
	render(<Stub initialEntries={['/']} />)
	const user = userEvent.setup()

	const appleButton = await screen.findByRole('button', {
		name: 'Need, Apples',
	})
	await user.click(appleButton)
	await waitFor(() => expect(appleButton).toHaveAttribute('aria-busy', 'true'))
	// In flight the row already reads as done, so a second tap is not invited.
	expect(appleButton).toHaveTextContent('On list')
	// The row does not move or disappear — this list is not a queue.
	expect(
		within(screen.getByRole('list', { name: 'Staples' })).getAllByRole(
			'listitem',
		)[0],
	).toHaveTextContent('Apples')

	finishAction?.()
	await waitFor(() => expect(appleButton).not.toHaveAttribute('aria-busy'))
	// The loader has revalidated, so the row keeps saying it without the
	// in-flight guess holding it there.
	expect(
		screen.getByRole('button', { name: 'On list, Apples' }),
	).toHaveTextContent('On list')
	// The live region is fed from the row, so it settles a tick after the
	// fetcher does.
	await waitFor(() =>
		expect(
			screen
				.getAllByRole('status')
				.find((el) => el.classList.contains('sr-only')),
		).toHaveTextContent('Apples was added to Next shop.'),
	)
	expect(appleButton).toHaveFocus()
})

test('add keeps its controls visible through pending and failure states', async () => {
	let finishAdd: (() => void) | undefined
	const addCanFinish = new Promise<void>((resolve) => {
		finishAdd = resolve
	})
	const Stub = createRoutesStub([
		{
			path: '/',
			Component: () => (
				<ActiveStaples
					staples={[{ id: 'salt', displayName: 'Salt', onShoppingList: false }]}
				/>
			),
			action: async ({ request }) => {
				await request.formData()
				await addCanFinish
				return {
					status: 'error',
					action: 'add-staple',
					message: 'Could not add Garlic. Try again.',
				}
			},
		},
	])
	render(<Stub initialEntries={['/']} />)
	const user = userEvent.setup()

	expect(screen.queryByRole('searchbox', { name: 'Search Staples' })).toBeNull()
	const addButton = screen.getByRole('button', { name: 'Add Staple' })
	await user.click(addButton)
	await user.type(
		screen.getByRole('textbox', { name: 'Add a Staple' }),
		'Garlic',
	)
	await user.click(screen.getByRole('button', { name: 'Add' }))
	expect(await screen.findByRole('button', { name: 'Adding…' })).toBeDisabled()
	finishAdd?.()
	expect(await screen.findByRole('alert', { name: '' })).toHaveTextContent(
		'Could not add Garlic. Try again.',
	)
	await user.click(screen.getByRole('button', { name: 'Cancel' }))
	await user.click(screen.getByRole('button', { name: 'Add Staple' }))
	expect(screen.queryByText('Could not add Garlic. Try again.')).toBeNull()
	await user.click(screen.getByRole('button', { name: 'Cancel' }))
})

test('an empty list explains what a Staple is for without redundant subtitle', () => {
	const Stub = createRoutesStub([
		{ path: '/', Component: () => <ActiveStaples staples={[]} /> },
	])
	render(<Stub initialEntries={['/']} />)

	expect(screen.getByRole('heading', { name: 'No Staples yet' })).toBeVisible()
	expect(screen.queryByText('Things you usually have.')).toBeNull()
	expect(screen.queryByRole('list', { name: 'Staples' })).toBeNull()
	expect(screen.getByRole('button', { name: 'Add Staple' })).toBeVisible()
})

test('shows inline offline strip and Waiting to sync cue on queued Staple rows, and guards offline re-taps on onShoppingList rows', async () => {
	await using _env = setupOfflineEnv()
	await shoppingOutboxManager.setScope({ userId: 'u1', householdId: 'h1' })
	Object.defineProperty(navigator, 'onLine', {
		configurable: true,
		get: () => false,
	})
	const enqueueSpy = vi.spyOn(shoppingOutboxManager, 'enqueueAdd')
	const Stub = createRoutesStub([
		{
			path: '/staples',
			Component: () => (
				<ActiveStaples
					staples={[
						{ id: 'salt', displayName: 'Salt', onShoppingList: true },
						{ id: 'pepper', displayName: 'Pepper', onShoppingList: false },
					]}
				/>
			),
		},
	])
	render(<Stub initialEntries={['/staples']} />)
	const user = userEvent.setup()

	expect(screen.getByTestId('staples-offline-strip')).toHaveTextContent(
		/Offline · Need queues until you reconnect\. Adding a new Staple needs a connection\./,
	)

	// Guard offline re-tap on a Staple already onShoppingList.
	await user.click(screen.getByRole('button', { name: 'On list, Salt' }))
	expect(enqueueSpy).not.toHaveBeenCalled()
	expect(screen.getByText('Salt is already on Next shop.')).toBeInTheDocument()

	// Tapping Pepper queues it and shows Waiting to sync.
	await user.click(screen.getByRole('button', { name: 'Need, Pepper' }))
	expect(await screen.findByText('Waiting to sync')).toBeVisible()
	expect(enqueueSpy).toHaveBeenCalledTimes(1)
	expect(screen.getByTestId('staples-offline-strip')).toHaveTextContent(
		/Offline · 1 change waiting to sync/,
	)

	// Re-tapping queued Pepper offline is guarded and does not enqueue again.
	await user.click(screen.getByRole('button', { name: 'On list, Pepper' }))
	expect(enqueueSpy).toHaveBeenCalledTimes(1)
})

test('tapping Need offline queues into outbox with literalName, deduplicates, preserves verbatim name, and shows optimistic On list', async () => {
	await using _env = setupOfflineEnv()
	await shoppingOutboxManager.setScope({ userId: 'u1', householdId: 'h1' })
	Object.defineProperty(navigator, 'onLine', {
		configurable: true,
		get: () => false,
	})
	const actionSpy = vi.fn(async () => ({ status: 'success' }))
	const Stub = createRoutesStub([
		{
			path: '/staples',
			Component: () => (
				<ActiveStaples
					staples={[
						{
							id: 'spice',
							displayName: '5 spice powder',
							onShoppingList: false,
						},
					]}
				/>
			),
			action: actionSpy,
		},
	])
	render(<Stub initialEntries={['/staples']} />)
	const user = userEvent.setup()

	const needButton = screen.getByRole('button', {
		name: 'Need, 5 spice powder',
	})
	await user.click(needButton)

	await waitFor(() =>
		expect(
			screen.getByRole('button', { name: 'On list, 5 spice powder' }),
		).toBeVisible(),
	)
	expect(actionSpy).not.toHaveBeenCalled()

	const queued = shoppingOutboxManager.getQueuedAdds('')
	expect(queued).toHaveLength(1)
	expect(queued[0]).toMatchObject({
		name: '5 spice powder',
		quantity: null,
		unit: null,
		horizon: 'next',
		literalName: true,
	})

	// Second tap offline deduplicates cleanly.
	await user.click(
		screen.getByRole('button', { name: 'On list, 5 spice powder' }),
	)
	await waitFor(() =>
		expect(shoppingOutboxManager.getQueuedAdds('')).toHaveLength(1),
	)
	expect(actionSpy).not.toHaveBeenCalled()
})

test('tapping Need offline without an outbox scope shows an inline error instead of crashing', async () => {
	await using _env = setupOfflineEnv()
	await shoppingOutboxManager.clearOnLogout()
	Object.defineProperty(navigator, 'onLine', {
		configurable: true,
		get: () => false,
	})
	const actionSpy = vi.fn(async () => ({ status: 'success' }))
	const Stub = createRoutesStub([
		{
			path: '/staples',
			Component: () => (
				<ActiveStaples
					staples={[{ id: 'salt', displayName: 'Salt', onShoppingList: false }]}
				/>
			),
			action: actionSpy,
		},
	])
	render(<Stub initialEntries={['/staples']} />)
	const user = userEvent.setup()

	await user.click(screen.getByRole('button', { name: 'Need, Salt' }))
	expect(await screen.findByRole('alert')).toHaveTextContent(
		'You’re offline — couldn’t add Salt.',
	)
	expect(actionSpy).not.toHaveBeenCalled()
})

test('Add Staple offline shows inline error without hitting server action and clears on input change', async () => {
	await using _env = setupOfflineEnv()
	Object.defineProperty(navigator, 'onLine', {
		configurable: true,
		get: () => false,
	})
	const actionSpy = vi.fn(async () => ({ status: 'success' }))
	const Stub = createRoutesStub([
		{
			path: '/staples',
			Component: () => (
				<ActiveStaples
					staples={[{ id: 'salt', displayName: 'Salt', onShoppingList: false }]}
				/>
			),
			action: actionSpy,
		},
	])
	render(<Stub initialEntries={['/staples']} />)
	const user = userEvent.setup()

	await user.click(screen.getByRole('button', { name: 'Add Staple' }))
	const input = screen.getByRole('textbox', { name: 'Add a Staple' })
	await user.type(input, 'Garlic')
	await user.click(screen.getByRole('button', { name: 'Add' }))

	expect(await screen.findByRole('alert')).toHaveTextContent(
		'You’re offline — couldn’t add Staple.',
	)
	expect(actionSpy).not.toHaveBeenCalled()

	await user.type(input, 's')
	expect(screen.queryByText('You’re offline — couldn’t add Staple.')).toBeNull()
})

test('drops "Things you usually have." subtitle once Staples is populated', () => {
	renderStaples()
	expect(screen.queryByText('Things you usually have.')).toBeNull()
})

test('queues a follow-up revalidation when a second add flushes while revalidation is in flight', async () => {
	await using _env = setupOfflineEnv()
	let loaderCalls = 0
	let releaseFirst!: () => void
	const firstLoadGate = new Promise<void>((resolve) => {
		releaseFirst = resolve
	})
	let flushedListener: ((payload: { key: string }) => void) | undefined
	vi.spyOn(shoppingOutboxManager, 'onAddFlushed').mockImplementation(
		(listener) => {
			flushedListener = listener
			return () => {
				flushedListener = undefined
			}
		},
	)

	function TestRoute() {
		const loaderData = useLoaderData() as {
			staples: Array<{
				id: string
				displayName: string
				onShoppingList: boolean
			}>
		}
		return <ActiveStaples staples={loaderData.staples} />
	}

	const Stub = createRoutesStub([
		{
			path: '/staples',
			Component: TestRoute,
			HydrateFallback: () => null,
			loader: async () => {
				loaderCalls++
				if (loaderCalls === 2) {
					await firstLoadGate
				}
				return {
					staples: [{ id: 'salt', displayName: 'Salt', onShoppingList: false }],
				}
			},
		},
	])
	render(<Stub initialEntries={['/staples']} />)
	await screen.findByRole('button', { name: 'Need, Salt' })
	expect(loaderCalls).toBe(1)

	// First flush starts loader call #2 and pauses inside it.
	flushedListener?.({ key: 'k1' })
	await waitFor(() => expect(loaderCalls).toBe(2))

	// Second flush arrives while revalidator is busy; must be queued and run once #2 settles.
	flushedListener?.({ key: 'k2' })
	releaseFirst()
	await waitFor(() => expect(loaderCalls).toBe(3))
})
