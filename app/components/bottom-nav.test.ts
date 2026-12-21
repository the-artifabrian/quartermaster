import { expect, test } from 'vitest'
import { isTabRootPath, navItemMatchesPath, navItems } from './bottom-nav.tsx'

// Failure list:
// 1. navItems contains the 4 destinations in order: Recipes, Plan, Shopping, Settings.
// 2. isTabRootPath stays true for /staples (and /staples/) and /recipes/menus, false for subpages.
// 3. navItemMatchesPath maps both /shopping and /staples to the Shopping tab, never colliding prefixes.

test('navItems has 4 destinations in order', () => {
	expect(navItems.map((item) => [item.label, item.to])).toEqual([
		['Recipes', '/recipes'],
		['Plan', '/plan'],
		['Shopping', '/shopping'],
		['Settings', '/settings/profile'],
	])
})

test('isTabRootPath treats /staples and /recipes/menus as tab roots', () => {
	for (const path of [
		'/recipes',
		'/recipes/menus',
		'/plan',
		'/shopping',
		'/staples',
		'/staples/',
		'/settings/profile',
	]) {
		expect(isTabRootPath(path)).toBe(true)
	}
	for (const path of [
		'/recipes/123',
		'/recipes/menus/123',
		'/shopping/extra',
		'/staples/extra',
		'/settings/profile/household',
	]) {
		expect(isTabRootPath(path)).toBe(false)
	}
})

test('Shopping nav item matches /shopping and /staples without prefix collisions', () => {
	const shopping = navItems.find((item) => item.to === '/shopping')!
	for (const path of ['/shopping', '/shopping/x', '/staples', '/staples/x']) {
		expect(navItemMatchesPath(shopping, path)).toBe(true)
	}
	for (const path of [
		'/shopping-list',
		'/staples-extra',
		'/recipes',
		'/plan',
		'/settings/profile',
	]) {
		expect(navItemMatchesPath(shopping, path)).toBe(false)
	}
})
