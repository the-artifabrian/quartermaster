/**
 * @vitest-environment jsdom
 */
import { render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { createRoutesStub } from 'react-router'
import { expect, test, vi } from 'vitest'
import { loaderCache } from '#app/utils/loader-cache.ts'
import { UndoToaster, useDeleteWithUndo } from './undo-delete.tsx'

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

// Sonner's toast pointer handlers call pointer capture APIs absent in jsdom.
if (!HTMLElement.prototype.setPointerCapture) {
	HTMLElement.prototype.setPointerCapture = () => {}
}
if (!HTMLElement.prototype.releasePointerCapture) {
	HTMLElement.prototype.releasePointerCapture = () => {}
}

test('delete-shopping clears loaderCache on delete and restore without posting qm-data-invalidate', async () => {
	using sw = stubServiceWorker()
	const clearSpy = vi.spyOn(loaderCache, 'clear')
	vi.stubGlobal(
		'fetch',
		vi.fn(async (_url, init) => {
			const body = JSON.parse(String(init?.body)) as { intent: string }
			if (body.intent === 'delete-shopping') {
				return new Response(
					JSON.stringify({ status: 'deleted', token: 'snap-1' }),
					{ status: 200, headers: { 'Content-Type': 'application/json' } },
				)
			}
			if (body.intent === 'restore') {
				return new Response(JSON.stringify({ status: 'restored' }), {
					status: 200,
					headers: { 'Content-Type': 'application/json' },
				})
			}
			return new Response('{}', { status: 400 })
		}),
	)

	function Page() {
		const deleteWithUndo = useDeleteWithUndo()
		return (
			<>
				<button
					type="button"
					onClick={() =>
						deleteWithUndo({
							key: 'shopping:item-1',
							hides: ['item-1'],
							message: 'Deleted milk',
							what: 'milk',
							request: { intent: 'delete-shopping', itemIds: ['item-1'] },
						})
					}
				>
					Delete milk
				</button>
				<UndoToaster />
			</>
		)
	}

	const Stub = createRoutesStub([{ path: '/shopping', Component: Page }])
	render(<Stub initialEntries={['/shopping']} />)

	await userEvent.click(
		await screen.findByRole('button', { name: 'Delete milk' }),
	)
	await waitFor(() => expect(clearSpy).toHaveBeenCalledTimes(1))
	expect(invalidationsSent(sw.postMessage)).toHaveLength(0)

	await userEvent.click(await screen.findByRole('button', { name: 'Undo' }))
	await waitFor(() => expect(clearSpy).toHaveBeenCalledTimes(2))
	expect(invalidationsSent(sw.postMessage)).toHaveLength(0)
})

test.each([
	{
		label: 'delete-meal',
		key: 'meal:meal-1',
		request: {
			intent: 'delete-meal' as const,
			mealId: 'meal-1',
			removeShoppingContributions: false,
		},
	},
	{
		label: 'remove-staple',
		key: 'staple:staple-1',
		request: {
			intent: 'remove-staple' as const,
			stapleId: 'staple-1',
		},
	},
])(
	'$label clears loaderCache and posts qm-data-invalidate on delete and restore',
	async ({ label, key, request }) => {
		using sw = stubServiceWorker()
		const clearSpy = vi.spyOn(loaderCache, 'clear')
		vi.stubGlobal(
			'fetch',
			vi.fn(async (_url, init) => {
				const body = JSON.parse(String(init?.body)) as { intent: string }
				if (body.intent === 'restore') {
					return new Response(JSON.stringify({ status: 'restored' }), {
						status: 200,
						headers: { 'Content-Type': 'application/json' },
					})
				}
				return new Response(
					JSON.stringify({ status: 'deleted', token: 'snap-2' }),
					{ status: 200, headers: { 'Content-Type': 'application/json' } },
				)
			}),
		)

		function Page() {
			const deleteWithUndo = useDeleteWithUndo()
			return (
				<>
					<button
						type="button"
						onClick={() =>
							deleteWithUndo({
								key,
								hides: [key],
								message: `Deleted ${label}`,
								what: label,
								request,
							})
						}
					>
						Trigger {label}
					</button>
					<UndoToaster />
				</>
			)
		}

		const Stub = createRoutesStub([{ path: '/plan', Component: Page }])
		render(<Stub initialEntries={['/plan']} />)

		await userEvent.click(
			await screen.findByRole('button', { name: `Trigger ${label}` }),
		)
		await waitFor(() =>
			expect(invalidationsSent(sw.postMessage)).toHaveLength(1),
		)
		expect(clearSpy).toHaveBeenCalledTimes(1)

		await userEvent.click(await screen.findByRole('button', { name: 'Undo' }))
		await waitFor(() =>
			expect(invalidationsSent(sw.postMessage)).toHaveLength(2),
		)
		expect(clearSpy).toHaveBeenCalledTimes(2)
	},
)
