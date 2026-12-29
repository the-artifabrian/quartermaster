import {
	type MouseEvent as ReactMouseEvent,
	useEffect,
	useRef,
	useState,
} from 'react'
import { Link, useLocation, useNavigate, useNavigation } from 'react-router'
import { cn } from '#app/utils/misc.tsx'
import { VIA_TAB_BAR } from '#app/utils/nav-direction.ts'
import { haptic } from '#app/utils/shell-bridge.ts'
import { useHasShoppingActivityDot } from '#app/hooks/use-shopping-activity-dot.ts'
import { useOptionalUser } from '#app/utils/user.ts'
import { type BottomNavDestination, useBottomNavTiming } from './nav-timing.tsx'
import {
	DEFAULT_RECIPES_LIBRARY_ROOT,
	isRecipesTabPath,
	type RecipesLibraryRoot,
	recipesLibraryRootAfter,
} from './recipes-library-root.ts'
import {
	DEFAULT_SHOPPING_LIBRARY_ROOT,
	type ShoppingLibraryRoot,
	shoppingLibraryRootAfter,
} from './shopping-library-root.ts'
import { Icon, type IconName } from './ui/icon.tsx'

type NavItem = {
	to: string
	label: string
	destination: BottomNavDestination
	matchPaths?: string[]
} & (
	| { icon: IconName; iconFilled: IconName }
	/** Drawn as the user's initial in a ring: Settings. */
	| { initial: true }
)

/**
 * The tabs, in the order the bar shows them. The order lives here alone, so
 * moving a tab is moving its entry.
 */
export const navItems: NavItem[] = [
	{
		to: '/recipes',
		icon: 'cookie' as IconName,
		iconFilled: 'cookie-filled' as IconName,
		label: 'Recipes',
		destination: 'recipes',
		matchPaths: ['/recipes'],
	},
	{
		to: '/plan',
		icon: 'calendar' as IconName,
		iconFilled: 'calendar-filled' as IconName,
		label: 'Plan',
		destination: 'plan',
		matchPaths: ['/plan'],
	},
	{
		to: '/shopping',
		icon: 'cart' as IconName,
		iconFilled: 'cart-filled' as IconName,
		label: 'Shopping',
		destination: 'shop',
		matchPaths: ['/shopping', '/staples'],
	},
	{
		to: '/settings/profile',
		initial: true,
		label: 'Settings',
		destination: 'settings',
		matchPaths: ['/settings'],
	},
]

export function isNormalLinkActivation(
	event: ReactMouseEvent<HTMLAnchorElement>,
) {
	return (
		event.button === 0 &&
		!event.metaKey &&
		!event.ctrlKey &&
		!event.shiftKey &&
		!event.altKey &&
		(!event.currentTarget.target || event.currentTarget.target === '_self')
	)
}

/**
 * A tab's own page: the page its tab opens, Menus (the Recipes tab's other
 * library), or Staples (beside Shopping). Not a page pushed on a tab, nor a
 * page not found under one.
 */
export function isTabRootPath(pathname: string) {
	const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname
	return (
		path === '/recipes/menus' ||
		path === '/staples' ||
		navItems.some((item) => item.to === path)
	)
}

function pathIsInTab(path: string | undefined, tabPath: string) {
	return path === tabPath || path?.startsWith(`${tabPath}/`) === true
}

export function navItemMatchesPath(
	item: NavItem,
	pathname: string | undefined,
) {
	const paths = item.matchPaths ?? [item.to]
	return paths.some((path) =>
		path === '/' ? pathname === '/' : pathIsInTab(pathname, path),
	)
}

function navItemForPath(tabPath: string) {
	return navItems.find((item) => item.to === tabPath)
}

function tabMatchesPath(pathname: string | undefined, tabPath: string) {
	const item = navItemForPath(tabPath)
	return item
		? navItemMatchesPath(item, pathname)
		: pathIsInTab(pathname, tabPath)
}

/**
 * `hidden` on an edit screen: the bar stays mounted without its markup, so
 * the stack each tab restores survives the edit screen.
 */
export function BottomNav({
	hidden = false,
	householdId = null,
}: {
	hidden?: boolean
	householdId?: string | null
}) {
	const location = useLocation()
	const navigation = useNavigation()
	const navigate = useNavigate()
	const user = useOptionalUser()
	const identity = user?.id && householdId ? `${user.id}-${householdId}` : null
	const showShoppingDot = useHasShoppingActivityDot()
	const timing = useBottomNavTiming()
	const lastPathPerTab = useRef<Record<string, string>>({})
	const inputRef = useRef<{ tabPath: string; startedAt: number } | null>(null)
	const pendingStartedRef = useRef(false)
	// The tab a press already switched to, so the click that follows the press
	// does not switch a second time.
	const pressNavigatedRef = useRef<string | null>(null)
	const suppressClickRef = useRef(false)
	const pillRef = useRef<HTMLDivElement>(null)
	const lensRef = useRef<HTMLSpanElement>(null)
	const dragRef = useRef<{
		pointerId: number
		startX: number
		startedAt: number
		sourceTab: string
		dragging: boolean
		hoveredIdx: number
	} | null>(null)
	const [pressedTab, setPressedTab] = useState<string | null>(null)
	const [dragHoveredTab, setDragHoveredTab] = useState<string | null>(null)
	const [pendingInput, setPendingInput] = useState<{
		tabPath: string
		startedAt: number
		fromLocationKey: string
		supersededPathname: string | undefined
	} | null>(null)

	// The library a re-tap on the Recipes tab pops to, and the screen a re-tap
	// on the Shopping tab pops to. Derived in render, not in an effect: a
	// re-tap reads the href of the render that showed the page, and nothing
	// re-renders the bar between a list link's navigation and the tap that
	// follows it.
	const [library, setLibrary] = useState<{
		identity: string | null
		locationKey: string
		pathname: string
		root: RecipesLibraryRoot
	}>(() => ({
		identity,
		locationKey: location.key,
		pathname: location.pathname,
		root: recipesLibraryRootAfter(DEFAULT_RECIPES_LIBRARY_ROOT, {
			pathname: location.pathname,
			enteredFromOutside: false,
		}),
	}))
	const [shoppingRoot, setShoppingRoot] = useState<{
		identity: string | null
		locationKey: string
		root: ShoppingLibraryRoot
	}>(() => ({
		identity,
		locationKey: location.key,
		root: shoppingLibraryRootAfter(DEFAULT_SHOPPING_LIBRARY_ROOT, {
			pathname: location.pathname,
		}),
	}))
	useEffect(() => {
		lastPathPerTab.current = {}
	}, [identity])
	if (library.identity !== identity) {
		setLibrary({
			identity,
			locationKey: location.key,
			pathname: location.pathname,
			root: DEFAULT_RECIPES_LIBRARY_ROOT,
		})
	} else if (library.locationKey !== location.key) {
		// The tab bar restoring the tab's last page, or Back returning to it,
		// continues the same stack. Only a link from another tab (a planned
		// Recipe on the Plan) starts a new one.
		const restored =
			lastPathPerTab.current['/recipes'] === location.pathname + location.search
		setLibrary({
			identity,
			locationKey: location.key,
			pathname: location.pathname,
			root: recipesLibraryRootAfter(library.root, {
				pathname: location.pathname,
				enteredFromOutside: !isRecipesTabPath(library.pathname) && !restored,
			}),
		})
	}
	if (shoppingRoot.identity !== identity) {
		setShoppingRoot({
			identity,
			locationKey: location.key,
			root: shoppingLibraryRootAfter(DEFAULT_SHOPPING_LIBRARY_ROOT, {
				pathname: location.pathname,
			}),
		})
	} else if (shoppingRoot.locationKey !== location.key) {
		setShoppingRoot({
			identity,
			locationKey: location.key,
			root: shoppingLibraryRootAfter(shoppingRoot.root, {
				pathname: location.pathname,
			}),
		})
	}

	// Track the last visited path for each tab section
	useEffect(() => {
		for (const item of navItems) {
			if (navItemMatchesPath(item, location.pathname)) {
				lastPathPerTab.current[item.to] = location.pathname + location.search
				break
			}
		}
	}, [location.pathname, location.search])

	useEffect(() => {
		if (!pendingInput) return
		const clearPending = () => {
			timing.cancel(pendingInput.startedAt)
			pendingStartedRef.current = false
			setPendingInput(null)
		}

		// A committed destination, error boundary, back/forward action, or redirect
		// replaces the location key. The committed tab styling can take over.
		if (location.key !== pendingInput.fromLocationKey) {
			clearPending()
			return
		}

		if (navigation.state !== 'idle') {
			const pathname = navigation.location?.pathname
			if (tabMatchesPath(pathname, pendingInput.tabPath)) {
				pendingStartedRef.current = true
			} else if (pathname && pathname !== pendingInput.supersededPathname) {
				// The navigation this tap interrupted can still be reported until
				// the router starts the new one (it may first discover the route),
				// so only a different destination means the tap went elsewhere.
				clearPending()
			}
			return
		}

		if (pendingStartedRef.current) {
			clearPending()
		}
	}, [
		location.key,
		navigation.location?.pathname,
		navigation.state,
		pendingInput,
		timing,
	])

	const startTabNavigation = (
		item: NavItem,
		destinationPath: string,
		startedAt: number,
	) => {
		inputRef.current = null
		pendingStartedRef.current = false
		setPendingInput({
			tabPath: item.to,
			startedAt,
			fromLocationKey: location.key,
			supersededPathname:
				navigation.state === 'idle' ? undefined : navigation.location?.pathname,
		})
		timing.begin({
			destination: item.destination,
			destinationPath,
			tabPath: item.to,
			startedAt,
		})
	}

	if (!user || hidden) return null

	const rawActiveIndex = navItems.findIndex((item) =>
		dragHoveredTab
			? item.to === dragHoveredTab
			: pendingInput
				? item.to === pendingInput.tabPath
				: navItemMatchesPath(item, location.pathname),
	)
	const restActiveIndex = navItems.findIndex((item) =>
		pendingInput
			? item.to === pendingInput.tabPath
			: navItemMatchesPath(item, location.pathname),
	)

	function tabIndexAtClientX(clientX: number) {
		const pill = pillRef.current
		if (!pill) return Math.max(0, rawActiveIndex)
		const rect = pill.getBoundingClientRect()
		const innerLeft = rect.left + pill.clientLeft + 4
		const innerWidth = Math.max(1, pill.clientWidth - 8)
		const frac = Math.max(
			0,
			Math.min(0.9999, (clientX - innerLeft) / innerWidth),
		)
		return Math.floor(frac * navItems.length)
	}

	function positionLensForClientX(clientX: number) {
		const pill = pillRef.current
		const lens = lensRef.current
		if (!pill || !lens) return
		const rect = pill.getBoundingClientRect()
		const innerLeft = rect.left + pill.clientLeft + 4
		const innerWidth = Math.max(1, pill.clientWidth - 8)
		const segWidth = innerWidth / navItems.length
		const targetX = clientX - innerLeft - segWidth / 2
		const clampedX = Math.max(0, Math.min(innerWidth - segWidth, targetX))
		const reducedMotion =
			typeof window.matchMedia === 'function' &&
			window.matchMedia('(prefers-reduced-motion: reduce)').matches
		lens.style.transition = 'none'
		lens.style.transform = reducedMotion
			? `translate3d(${clampedX}px, 0, 0)`
			: `translate3d(${clampedX}px, 0, 0) scale(1.03)`
	}

	function snapLensToRest() {
		const lens = lensRef.current
		if (!lens) return
		lens.style.transition = ''
		lens.style.transform = `translate3d(${Math.max(0, restActiveIndex) * 100}%, 0, 0)`
	}

	function handlePillPointerUp(event: React.PointerEvent<HTMLDivElement>) {
		const drag = dragRef.current
		if (!drag || drag.pointerId !== event.pointerId) return
		dragRef.current = null
		const targetIdx = tabIndexAtClientX(event.clientX)
		const targetItem = navItems[targetIdx]
		setDragHoveredTab(null)
		setPressedTab(null)
		if (!targetItem) {
			snapLensToRest()
			return
		}
		if (drag.dragging) {
			// A captured pointerup suppresses <Link>'s click; clear any stale flag
			// and suppress a trailing synthetic click on the pill container.
			pressNavigatedRef.current = null
			suppressClickRef.current = true
			window.setTimeout(() => {
				suppressClickRef.current = false
			}, 0)
			const isTargetCurrent = navItemMatchesPath(targetItem, location.pathname)
			const tabRoot =
				targetItem.to === '/recipes'
					? library.root
					: targetItem.to === '/shopping'
						? showShoppingDot && isTargetCurrent
							? '/shopping'
							: shoppingRoot.root
						: targetItem.to
			const isOnSubPage = isTargetCurrent && location.pathname !== tabRoot
			// Snap back visually if we stay on the same page; otherwise slide to target.
			const lens = lensRef.current
			if (lens) {
				lens.style.transition = ''
				lens.style.transform = `translate3d(${targetIdx * 100}%, 0, 0)`
			}
			if (isTargetCurrent && !isOnSubPage) return
			const linkTo = isTargetCurrent
				? tabRoot
				: (lastPathPerTab.current[targetItem.to] ?? targetItem.to)
			const defaultShouldRevalidate = isTargetCurrent ? undefined : false
			if (isOnSubPage) delete lastPathPerTab.current[targetItem.to]
			startTabNavigation(targetItem, linkTo, drag.startedAt)
			void navigate(linkTo, {
				defaultShouldRevalidate,
				state: VIA_TAB_BAR,
			})
			return
		}
		// Non-drag release on the active tab: perform the normal re-tap to root.
		snapLensToRest()
		const isActive = navItemMatchesPath(targetItem, location.pathname)
		if (!isActive || targetItem.to !== drag.sourceTab) return
		const tabRoot =
			targetItem.to === '/recipes'
				? library.root
				: targetItem.to === '/shopping'
					? showShoppingDot
						? '/shopping'
						: shoppingRoot.root
					: targetItem.to
		const isOnSubPage = location.pathname !== tabRoot
		pressNavigatedRef.current = targetItem.to
		if (isOnSubPage) delete lastPathPerTab.current[targetItem.to]
		haptic('selection')
		startTabNavigation(targetItem, tabRoot, drag.startedAt)
		void navigate(tabRoot, {
			defaultShouldRevalidate: undefined,
			state: VIA_TAB_BAR,
		})
	}

	return (
		<nav
			aria-label="Main"
			data-bottom-nav=""
			className="pointer-events-none fixed inset-x-0 bottom-0 z-50 flex justify-center px-3 pb-[calc(var(--bottom-nav-inset)+var(--bottom-nav-gap))] md:hidden print:hidden"
		>
			<div
				ref={pillRef}
				data-bottom-nav-pill=""
				onClickCapture={(event) => {
					if (!suppressClickRef.current) return
					suppressClickRef.current = false
					event.preventDefault()
					event.stopPropagation()
				}}
				onPointerMove={(event) => {
					const drag = dragRef.current
					if (!drag || drag.pointerId !== event.pointerId) return
					if (!drag.dragging) {
						if (Math.abs(event.clientX - drag.startX) < 10) return
						drag.dragging = true
						try {
							event.currentTarget.setPointerCapture(event.pointerId)
						} catch {
							// Pointer may have already released.
						}
					}
					positionLensForClientX(event.clientX)
					const nextIdx = tabIndexAtClientX(event.clientX)
					if (nextIdx !== drag.hoveredIdx) {
						drag.hoveredIdx = nextIdx
						haptic('selection')
						const nextItem = navItems[nextIdx]
						if (nextItem) setDragHoveredTab(nextItem.to)
					}
				}}
				onPointerUp={handlePillPointerUp}
				onPointerCancel={(event) => {
					const drag = dragRef.current
					if (!drag || drag.pointerId !== event.pointerId) return
					dragRef.current = null
					setDragHoveredTab(null)
					setPressedTab(null)
					snapLensToRest()
				}}
				className="qm-glass pointer-events-auto relative isolate grid h-(--bottom-nav-h) w-full max-w-[22.25rem] touch-none items-center rounded-full p-1 select-none"
				style={{
					gridTemplateColumns: `repeat(${navItems.length}, minmax(0, 1fr))`,
				}}
			>
				{rawActiveIndex >= 0 ? (
					<span
						ref={lensRef}
						data-bottom-nav-lens=""
						aria-hidden="true"
						className="qm-glass-lens pointer-events-none absolute inset-y-1 left-1 -z-10 rounded-full transition-transform duration-300 ease-[cubic-bezier(0.22,1.18,0.36,1)] motion-reduce:transition-none"
						style={{
							width: `calc((100% - 0.5rem) / ${navItems.length})`,
							transform: `translate3d(${rawActiveIndex * 100}%, 0, 0)`,
						}}
					/>
				) : null}
				{navItems.map((item) => {
					const isActive = navItemMatchesPath(item, location.pathname)
					// The Recipes tab's root is whichever of its two libraries the
					// page below it was opened from; Shopping remembers Shopping or
					// Staples, unless the activity dot is lit while on Staples — then
					// a re-tap jumps straight to Shopping to clear it.
					const tabRoot =
						item.to === '/recipes'
							? library.root
							: item.to === '/shopping'
								? showShoppingDot && isActive
									? '/shopping'
									: shoppingRoot.root
								: item.to
					const isOnSubPage = isActive && location.pathname !== tabRoot
					// Switching tabs: restore last position. Active tab on sub-page: go to root.
					const linkTo = isActive
						? tabRoot
						: (lastPathPerTab.current[item.to] ?? item.to)
					const isPressed = pressedTab === item.to
					const isPending = pendingInput?.tabPath === item.to
					// As in a native tab bar, the tab being switched to looks selected
					// at once and the one being left does not. aria-current stays
					// with the page that is showing.
					const isSelected = dragHoveredTab
						? dragHoveredTab === item.to
						: pendingInput
							? isPending
							: isActive
					// Single fetch would otherwise rerun the root loader on every tab
					// switch, so even a page from the loader cache waited on a round
					// trip. A pending toast still revalidates it (root
					// shouldRevalidate), and so does the cached page's revalidation.
					// Only between tabs: the target page is then always a new route,
					// which loads anyway, while within a tab the same route with a
					// different search must still load.
					const defaultShouldRevalidate = isActive ? undefined : false

					return (
						<Link
							key={item.to}
							to={linkTo}
							state={VIA_TAB_BAR}
							defaultShouldRevalidate={defaultShouldRevalidate}
							aria-current={isActive ? 'page' : undefined}
							aria-label={
								item.to === '/shopping' && showShoppingDot
									? 'Shopping, new changes'
									: undefined
							}
							aria-busy={isPending || undefined}
							data-bottom-nav-tab={item.destination}
							data-pending={isPending ? 'true' : undefined}
							data-pressed={isPressed ? 'true' : undefined}
							onPointerDown={(event) => {
								if (event.button !== 0 || !event.isPrimary) return
								const startedAt = performance.now()
								setPressedTab(item.to)
								if (
									event.metaKey ||
									event.ctrlKey ||
									event.shiftKey ||
									event.altKey
								) {
									// A modified press belongs to the browser (new tab or
									// window); the click decides.
									pressNavigatedRef.current = null
									inputRef.current = { tabPath: item.to, startedAt }
									return
								}
								// On the currently active tab, defer navigation to pointerup so
								// grabbing the lens lets you drag-scrub across tabs cleanly
								// without prematurely firing a navigation or clearing sub-page
								// history. Inactive tabs keep instant tap-on-pointerdown.
								if (isActive && !pendingInput) {
									dragRef.current = {
										pointerId: event.pointerId,
										startX: event.clientX,
										startedAt,
										sourceTab: item.to,
										dragging: false,
										hoveredIdx: tabIndexAtClientX(event.clientX),
									}
									return
								}
								// Switch on the press, as a native tab bar does, not on the
								// click that follows once the finger lifts. The bar is fixed
								// and does not scroll, so a press on it is a tap.
								pressNavigatedRef.current = item.to
								// A press on the tab the router is already switching to starts
								// nothing new. A pending look left by a blocked navigation does
								// not count.
								if (
									isPending &&
									navigation.state !== 'idle' &&
									navItemMatchesPath(item, navigation.location?.pathname)
								)
									return
								if (isOnSubPage) delete lastPathPerTab.current[item.to]
								haptic('selection')
								startTabNavigation(item, linkTo, startedAt)
								// No view transition: as in a native tab bar, the new tab
								// replaces the page in one frame.
								void navigate(linkTo, {
									defaultShouldRevalidate,
									state: VIA_TAB_BAR,
								})
							}}
							onPointerUp={() => setPressedTab(null)}
							onPointerCancel={() => {
								// No click follows a cancelled press.
								pressNavigatedRef.current = null
								if (inputRef.current?.tabPath === item.to)
									inputRef.current = null
								setPressedTab(null)
							}}
							onPointerLeave={(event) => {
								if (event.pointerType !== 'mouse') return
								if (inputRef.current?.tabPath === item.to)
									inputRef.current = null
								setPressedTab(null)
							}}
							onKeyDown={(event) => {
								if (event.key !== 'Enter' || event.repeat) return
								inputRef.current = {
									tabPath: item.to,
									startedAt: performance.now(),
								}
								setPressedTab(item.to)
							}}
							onKeyUp={(event) => {
								if (event.key === 'Enter') setPressedTab(null)
							}}
							onBlur={() => {
								// Pressing another tab blurs this one after that press set the
								// ref; clearing it then let the press's click navigate again.
								if (pressNavigatedRef.current === item.to)
									pressNavigatedRef.current = null
								inputRef.current = null
								setPressedTab(null)
							}}
							onClick={(event) => {
								// A keyboard click has detail 0; a pointer click follows the
								// press that already switched.
								if (event.detail > 0 && pressNavigatedRef.current === item.to) {
									pressNavigatedRef.current = null
									event.preventDefault()
									return
								}
								pressNavigatedRef.current = null
								if (isOnSubPage) delete lastPathPerTab.current[item.to]
								if (!isNormalLinkActivation(event) || event.defaultPrevented)
									return
								// Only a click no press switched gets here (the keyboard's), so
								// one tap gives one haptic.
								haptic('selection')

								const startedAt =
									inputRef.current?.tabPath === item.to
										? inputRef.current.startedAt
										: performance.now()
								setPressedTab(null)
								startTabNavigation(item, linkTo, startedAt)
							}}
							className={cn(
								'flex h-full flex-col items-center justify-center gap-0.5 rounded-full py-1.5 transition-[color,transform] duration-150',
								isSelected
									? 'text-primary'
									: 'text-foreground/72 hover:text-foreground',
								isPressed && 'scale-[0.95]',
								isPressed && !isSelected && 'text-foreground',
							)}
						>
							<span className="relative flex">
								{'initial' in item ? (
									<UserInitial selected={isSelected === true} />
								) : (
									<Icon
										name={isSelected ? item.iconFilled : item.icon}
										size="md"
									/>
								)}
								{item.to === '/shopping' && showShoppingDot && (
									<span
										aria-hidden="true"
										data-testid="shopping-activity-dot"
										className="bg-primary absolute -top-0.5 -right-0.5 size-2 rounded-full"
									/>
								)}
							</span>
							<span
								className={cn(
									'text-[0.6875rem] leading-3.5 whitespace-nowrap',
									isSelected ? 'font-semibold' : 'font-medium',
								)}
							>
								{item.label}
								{item.to === '/shopping' && showShoppingDot && (
									<span className="sr-only">, new changes</span>
								)}
							</span>
						</Link>
					)
				})}
			</div>
		</nav>
	)
}

/**
 * The Settings tab's icon: the user's initial in a 22px ring, sized to match
 * the other tabs' icons, filled when Settings is the tab showing. It takes the
 * tab's color, as the other icons do.
 */
function UserInitial({ selected }: { selected: boolean }) {
	const user = useOptionalUser()
	const initial = (user?.name ?? user?.username ?? '').charAt(0).toUpperCase()
	return (
		<span
			aria-hidden="true"
			data-user-initial=""
			className={cn(
				'flex size-[22px] items-center justify-center rounded-full border-[1.5px] border-current text-[0.625rem] leading-none font-semibold',
				selected && 'bg-current',
			)}
		>
			<span className={cn(selected && 'text-background')}>{initial}</span>
		</span>
	)
}
