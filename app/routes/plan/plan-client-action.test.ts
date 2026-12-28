import {
	isRouteErrorResponse,
	redirect,
	RouterContextProvider,
} from 'react-router'
import { expect, test } from 'vitest'
import { clientAction } from './index.tsx'

function args(intent: string, serverAction: () => Promise<unknown>) {
	return {
		request: new Request('https://useqm.app/plan', {
			method: 'POST',
			body: new URLSearchParams({ intent }),
		}),
		serverAction,
		params: {},
		context: new RouterContextProvider(),
	} as unknown as Parameters<typeof clientAction>[0]
}

test('a redirect from a Recipe add, such as to log in, still navigates', async () => {
	const login = redirect('/login?redirectTo=%2Fplan')
	await expect(
		clientAction(args('addMeal', () => Promise.reject(login))),
	).rejects.toBe(login)
})

test('a failure of any other Plan change still reaches the error boundary', async () => {
	const error = new Error('Unexpected Server Error')
	await expect(
		clientAction(args('addMenu', () => Promise.reject(error))),
	).rejects.toBe(error)
})

test('a successful add passes its result through', async () => {
	const ok = { status: 'success' as const }
	expect(await clientAction(args('addMeal', () => Promise.resolve(ok)))).toBe(
		ok,
	)
})

test('a 404 from updateMealDetails resolves as gone instead of hitting the error boundary', async () => {
	const notFound = new Response('Not Found', { status: 404 })
	expect(
		await clientAction(
			args('updateMealDetails', () => Promise.reject(notFound)),
		),
	).toEqual({ status: 'gone' })
})

test('a redirect from updateMealDetails still navigates', async () => {
	const moved = redirect('/plan?weekStart=2026-11-16&mealId=m1')
	await expect(
		clientAction(args('updateMealDetails', () => Promise.reject(moved))),
	).rejects.toBe(moved)
})

test('a network failure from updateMealDetails returns an offline error object', async () => {
	expect(
		await clientAction(
			args('updateMealDetails', () =>
				Promise.reject(new TypeError('Failed to fetch')),
			),
		),
	).toEqual({ status: 'error', offline: true })
})

function errorResponse(status: number, statusText: string, data = statusText) {
	const error = { status, statusText, internal: false, data }
	expect(isRouteErrorResponse(error)).toBe(true)
	return error
}

test('a Single Fetch 500 ErrorResponse from addMeal returns an error object', async () => {
	const serverError = errorResponse(500, 'Internal Server Error')
	expect(
		await clientAction(args('addMeal', () => Promise.reject(serverError))),
	).toEqual({ status: 'error', offline: false })
})

test('a Single Fetch 500 ErrorResponse from updateMealDetails returns a non-offline error object', async () => {
	const serverError = errorResponse(500, 'Internal Server Error')
	expect(
		await clientAction(
			args('updateMealDetails', () => Promise.reject(serverError)),
		),
	).toEqual({ status: 'error', offline: false })
})

test('a Single Fetch 404 ErrorResponse from updateMealDetails resolves as gone', async () => {
	const notFound = errorResponse(404, 'Not Found', 'Meal not found')
	expect(
		await clientAction(
			args('updateMealDetails', () => Promise.reject(notFound)),
		),
	).toEqual({ status: 'gone' })
})

test('addMealToShopping maps 404 to gone, 5xx/network to error, and propagates redirects/auth errors', async () => {
	expect(
		await clientAction(
			args('addMealToShopping', () =>
				Promise.reject(errorResponse(404, 'Not Found', 'Meal not found')),
			),
		),
	).toEqual({ status: 'gone' })

	expect(
		await clientAction(
			args('addMealToShopping', () =>
				Promise.reject(errorResponse(500, 'Internal Server Error')),
			),
		),
	).toEqual({ status: 'error', offline: false })

	expect(
		await clientAction(
			args('addMealToShopping', () =>
				Promise.reject(new TypeError('Failed to fetch')),
			),
		),
	).toEqual({ status: 'error', offline: true })

	const login = redirect('/login?redirectTo=%2Fplan')
	await expect(
		clientAction(args('addMealToShopping', () => Promise.reject(login))),
	).rejects.toBe(login)

	const forbidden = errorResponse(403, 'Forbidden')
	await expect(
		clientAction(args('addMealToShopping', () => Promise.reject(forbidden))),
	).rejects.toBe(forbidden)
})

test('addMenu, addTextMeal, addRecipeToMeal, and setMealCooked return offline error on network failure', async () => {
	for (const intent of [
		'addMenu',
		'addTextMeal',
		'addRecipeToMeal',
		'setMealCooked',
	]) {
		expect(
			await clientAction(
				args(intent, () => Promise.reject(new TypeError('Failed to fetch'))),
			),
		).toEqual({ status: 'error', offline: true })
	}

	expect(
		await clientAction(
			args('addRecipeToMeal', () =>
				Promise.reject(errorResponse(404, 'Not Found')),
			),
		),
	).toEqual({ status: 'gone' })
	expect(
		await clientAction(
			args('setMealCooked', () =>
				Promise.reject(errorResponse(404, 'Not Found')),
			),
		),
	).toEqual({ status: 'gone' })
})

test('refreshMealShopping maps 404 to gone, 5xx/network to error, and propagates redirects/auth errors', async () => {
	expect(
		await clientAction(
			args('refreshMealShopping', () =>
				Promise.reject(errorResponse(404, 'Not Found', 'Meal not found')),
			),
		),
	).toEqual({ status: 'gone' })

	expect(
		await clientAction(
			args('refreshMealShopping', () =>
				Promise.reject(new Response('Not Found', { status: 404 })),
			),
		),
	).toEqual({ status: 'gone' })

	expect(
		await clientAction(
			args('refreshMealShopping', () =>
				Promise.reject(errorResponse(500, 'Internal Server Error')),
			),
		),
	).toEqual({ status: 'error', offline: false })

	expect(
		await clientAction(
			args('refreshMealShopping', () =>
				Promise.reject(new TypeError('Failed to fetch')),
			),
		),
	).toEqual({ status: 'error', offline: true })

	const login = redirect('/login?redirectTo=%2Fplan')
	await expect(
		clientAction(args('refreshMealShopping', () => Promise.reject(login))),
	).rejects.toBe(login)

	const forbidden = errorResponse(403, 'Forbidden')
	await expect(
		clientAction(args('refreshMealShopping', () => Promise.reject(forbidden))),
	).rejects.toBe(forbidden)
})
