/**
 * @vitest-environment jsdom
 */
import { act, renderHook, waitFor } from '@testing-library/react'
import { HttpResponse, http } from 'msw'
import { expect, test, vi } from 'vitest'
import { server } from '#tests/setup/mocks-setup.ts'
import { usePlanChoices } from './plan-choices.tsx'

function payload(title: string, toTry = false) {
	return {
		recipes: [
			{
				id: 'r1',
				title,
				totalTime: 25,
				yieldAmount: null,
				yieldLabel: null,
				isFavorite: false,
				toTry,
				image: null,
				courses: [],
				seasons: [],
				ingredientNames: [],
				onThisWeekPlan: false,
				lastPlannedDate: null,
				sharedIngredients: [],
			},
		],
		menus: [],
		metadataOptions: { course: [], season: [] },
		weekStart: '2026-11-09',
	}
}

test('usePlanChoices invalidates on weekSignature cooked-state flip while keeping cached rows visible', async () => {
	let requests = 0
	server.use(
		http.get('*/resources/plan-choices', () => {
			requests++
			return HttpResponse.json(
				requests === 1
					? payload('First Load', true)
					: payload('After Cook', false),
			)
		}),
	)

	const { result, rerender } = renderHook(
		({ weekSignature }: { weekSignature: string }) =>
			usePlanChoices({ weekStart: '2026-11-09', weekSignature }),
		{ initialProps: { weekSignature: 'r1:0' } },
	)

	act(() => result.current.load())
	await waitFor(() => expect(result.current.state.status).toBe('success'))
	expect(
		result.current.state.status === 'success' &&
			result.current.state.recipes[0]!.toTry,
	).toBe(true)

	// Marking the Meal cooked flips weekSignature from r1:0 to r1:1
	rerender({ weekSignature: 'r1:1' })
	act(() => result.current.load())
	// Must keep cached rows visible instead of flashing back to loading
	expect(result.current.state.status).toBe('success')

	await waitFor(() =>
		expect(
			result.current.state.status === 'success' &&
				result.current.state.recipes[0]!.title,
		).toBe('After Cook'),
	)
	expect(requests).toBe(2)
})

test('usePlanChoices revalidates silently after 30s staleness window', async () => {
	vi.useFakeTimers({ shouldAdvanceTime: true })
	try {
		let requests = 0
		server.use(
			http.get('*/resources/plan-choices', () => {
				requests++
				return HttpResponse.json(
					requests === 1 ? payload('Initial') : payload('Refreshed'),
				)
			}),
		)

		const { result } = renderHook(() =>
			usePlanChoices({ weekStart: '2026-11-09', weekSignature: 'r1:0' }),
		)

		act(() => result.current.load())
		await waitFor(() => expect(result.current.state.status).toBe('success'))
		expect(requests).toBe(1)

		// Within 30s: cached response is reused without re-fetching
		act(() => {
			vi.advanceTimersByTime(10_000)
			result.current.load()
		})
		expect(requests).toBe(1)

		// Past 30s: background revalidation runs while keeping cached rows visible
		act(() => {
			vi.advanceTimersByTime(25_000)
			result.current.load()
		})
		expect(result.current.state.status).toBe('success')
		await waitFor(() =>
			expect(
				result.current.state.status === 'success' &&
					result.current.state.recipes[0]!.title,
			).toBe('Refreshed'),
		)
		expect(requests).toBe(2)
	} finally {
		vi.useRealTimers()
	}
})

test('usePlanChoices preserves cached rows on background error and retries on next load', async () => {
	let requests = 0
	server.use(
		http.get('*/resources/plan-choices', () => {
			requests++
			if (requests === 2) {
				return HttpResponse.json({ error: 'boom' }, { status: 500 })
			}
			return HttpResponse.json(
				requests === 1 ? payload('Cached') : payload('Recovered'),
			)
		}),
	)

	const { result, rerender } = renderHook(
		({ weekSignature }: { weekSignature: string }) =>
			usePlanChoices({ weekStart: '2026-11-09', weekSignature }),
		{ initialProps: { weekSignature: 'r1:0' } },
	)

	act(() => result.current.load())
	await waitFor(() => expect(result.current.state.status).toBe('success'))

	// Background refresh fails: cached rows must remain visible, loadedKey unchanged
	rerender({ weekSignature: 'r1:1' })
	act(() => result.current.load())
	await waitFor(() => expect(requests).toBe(2))
	expect(result.current.state.status).toBe('success')
	expect(
		result.current.state.status === 'success' &&
			result.current.state.recipes[0]!.title,
	).toBe('Cached')

	// Next load retries immediately because loadedKey/loadedAt were not updated
	act(() => result.current.load())
	await waitFor(() =>
		expect(
			result.current.state.status === 'success' &&
				result.current.state.recipes[0]!.title,
		).toBe('Recovered'),
	)
	expect(requests).toBe(3)
})

test('usePlanChoices aborts a superseded in-flight request so stale data never wins', async () => {
	let releaseFirst = () => {}
	const firstGate = new Promise<void>((resolve) => {
		releaseFirst = resolve
	})
	let requests = 0
	let firstAborted = false
	server.use(
		http.get('*/resources/plan-choices', async ({ request }) => {
			requests++
			const current = requests
			if (current === 1) {
				request.signal.addEventListener('abort', () => {
					firstAborted = true
				})
				await firstGate
				return HttpResponse.json(payload('Stale Response'))
			}
			return HttpResponse.json(payload('Fresh Response'))
		}),
	)

	const { result, rerender } = renderHook(
		({ weekSignature }: { weekSignature: string }) =>
			usePlanChoices({ weekStart: '2026-11-09', weekSignature }),
		{ initialProps: { weekSignature: 'r1:0' } },
	)

	act(() => result.current.load())
	await waitFor(() => expect(requests).toBe(1))

	// Change key and trigger a newer request while the first is still in flight
	rerender({ weekSignature: 'r1:1' })
	act(() => result.current.load())

	await waitFor(() =>
		expect(
			result.current.state.status === 'success' &&
				result.current.state.recipes[0]!.title,
		).toBe('Fresh Response'),
	)
	expect(firstAborted).toBe(true)

	// Releasing the superseded response must not overwrite fresh state
	releaseFirst()
	await act(async () => {
		await Promise.resolve()
	})
	expect(
		result.current.state.status === 'success' &&
			result.current.state.recipes[0]!.title,
	).toBe('Fresh Response')
})
