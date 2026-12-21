import { expect, test } from 'vitest'
import {
	DEFAULT_SHOPPING_LIBRARY_ROOT,
	isShoppingTabPath,
	shoppingLibraryRootAfter,
} from './shopping-library-root.ts'

// Failure list:
// 1. Default root is /shopping.
// 2. Landing on /staples from /shopping switches root to /staples.
// 3. Landing on /shopping from /staples switches root to /shopping.
// 4. Trailing slash or sub-path under /staples selects /staples.
// 5. Trailing slash or sub-path under /shopping selects /shopping.
// 6. Prefix-colliding paths (/staples-extra, /shopping-list) leave root alone.
// 7. Other tabs (/recipes, /recipes/menus, /plan, /settings/profile) leave root alone.
// 8. isShoppingTabPath accurately classifies Shopping/Staples vs other/colliding paths.

test('default root is /shopping', () => {
	expect(DEFAULT_SHOPPING_LIBRARY_ROOT).toBe('/shopping')
})

test('landing on /staples from /shopping switches the root to /staples', () => {
	expect(shoppingLibraryRootAfter('/shopping', { pathname: '/staples' })).toBe(
		'/staples',
	)
})

test('landing on /shopping from /staples switches the root to /shopping', () => {
	expect(shoppingLibraryRootAfter('/staples', { pathname: '/shopping' })).toBe(
		'/shopping',
	)
})

test('trailing slash or sub-path under /staples selects /staples', () => {
	expect(shoppingLibraryRootAfter('/shopping', { pathname: '/staples/' })).toBe(
		'/staples',
	)
	expect(
		shoppingLibraryRootAfter('/shopping', { pathname: '/staples/item' }),
	).toBe('/staples')
})

test('trailing slash or sub-path under /shopping selects /shopping', () => {
	expect(shoppingLibraryRootAfter('/staples', { pathname: '/shopping/' })).toBe(
		'/shopping',
	)
	expect(
		shoppingLibraryRootAfter('/staples', { pathname: '/shopping/item' }),
	).toBe('/shopping')
})

test('prefix-colliding paths leave the root unchanged', () => {
	expect(
		shoppingLibraryRootAfter('/shopping', { pathname: '/staples-extra' }),
	).toBe('/shopping')
	expect(
		shoppingLibraryRootAfter('/staples', { pathname: '/shopping-list' }),
	).toBe('/staples')
})

test('pages outside the Shopping tab leave the root unchanged', () => {
	for (const pathname of [
		'/recipes',
		'/recipes/menus',
		'/plan',
		'/settings/profile',
		'/inventory',
	]) {
		expect(shoppingLibraryRootAfter('/staples', { pathname })).toBe('/staples')
		expect(shoppingLibraryRootAfter('/shopping', { pathname })).toBe(
			'/shopping',
		)
	}
})

test('isShoppingTabPath matches /shopping and /staples trees only', () => {
	for (const pathname of [
		'/shopping',
		'/shopping/',
		'/shopping/anything',
		'/staples',
		'/staples/',
		'/staples/anything',
	]) {
		expect(isShoppingTabPath(pathname)).toBe(true)
	}
	for (const pathname of [
		'/recipes',
		'/plan',
		'/settings/profile',
		'/inventory',
		'/shopping-list',
		'/staples-extra',
	]) {
		expect(isShoppingTabPath(pathname)).toBe(false)
	}
})
