/**
 * Where a re-tap on the Shopping tab lands. The tab holds two screens,
 * Shopping and Staples, switched at the top of each (ShoppingSwitch /
 * ShoppingTitle). A re-tap on the active tab returns to whichever sub-root the
 * user is on, mirroring Recipes and Menus.
 */
export type ShoppingLibraryRoot = '/shopping' | '/staples'

export const DEFAULT_SHOPPING_LIBRARY_ROOT: ShoppingLibraryRoot = '/shopping'

export function isShoppingTabPath(pathname: string) {
	return (
		pathname === '/shopping' ||
		pathname.startsWith('/shopping/') ||
		pathname === '/staples' ||
		pathname.startsWith('/staples/')
	)
}

/**
 * The Shopping tab root after landing on `pathname`, given the root before it.
 *
 * - `/staples` (and paths under it) selects Staples.
 * - `/shopping` (and paths under it) selects Shopping.
 * - Any other path leaves the root alone, so switching tabs preserves it.
 */
export function shoppingLibraryRootAfter(
	root: ShoppingLibraryRoot,
	{ pathname }: { pathname: string },
): ShoppingLibraryRoot {
	if (pathname === '/staples' || pathname.startsWith('/staples/')) {
		return '/staples'
	}
	if (pathname === '/shopping' || pathname.startsWith('/shopping/')) {
		return '/shopping'
	}
	return root
}
