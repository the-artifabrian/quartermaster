import { type Request, type Response } from 'express'
import { expect, test } from 'vitest'
import { trailingSlashRedirect } from './trailing-slash.ts'

function run(url: string, method = 'GET') {
	const path = url.split('?')[0]!
	const req = { method, url, path } as unknown as Request
	let location: string | null = null
	let status: number | null = null
	let passedThrough = false
	const res = {
		redirect: (first: string | number, second?: string) => {
			if (typeof first === 'number') {
				status = first
				location = second ?? null
			} else {
				status = 302
				location = first
			}
		},
	} as unknown as Response
	trailingSlashRedirect()(req, res, () => {
		passedThrough = true
	})
	return { status, location, passedThrough }
}

test.each([
	['/recipes/', '/recipes'],
	['///recipes///', '/recipes'],
	['/\\evil.com/', '/evil.com'],
	['//\\evil.com/', '/evil.com'],
	['/recipes/\\evil/', '/recipes/evil'],
	['///', '/'],
	['/\\\\/', '/'],
	['/recipes/?a=1&b=2', '/recipes?a=1&b=2'],
	['/\\evil.com/?next=1', '/evil.com?next=1'],
])('GET %s redirects 302 to %s', (url, expected) => {
	expect(run(url)).toEqual({
		status: 302,
		location: expected,
		passedThrough: false,
	})
})

test('root path and paths without trailing slash pass through', () => {
	expect(run('/')).toEqual({
		status: null,
		location: null,
		passedThrough: true,
	})
	expect(run('/recipes')).toEqual({
		status: null,
		location: null,
		passedThrough: true,
	})
	expect(run('/recipes?a=1')).toEqual({
		status: null,
		location: null,
		passedThrough: true,
	})
})

test('non-GET requests pass through untouched', () => {
	for (const method of ['POST', 'PUT', 'DELETE', 'HEAD', 'OPTIONS']) {
		expect(run('/recipes/', method)).toEqual({
			status: null,
			location: null,
			passedThrough: true,
		})
	}
})
