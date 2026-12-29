import { useLayoutEffect, useRef, useState } from 'react'
import { Link, useFetcher, useLocation, useSearchParams } from 'react-router'
import { toast } from 'sonner'
import { Icon } from '#app/components/ui/icon.tsx'
import { useFetcherSettled } from '#app/hooks/use-fetcher-settled.ts'
import { formatScaleMultiplier } from '#app/utils/menu-validation.ts'
import { cn } from '#app/utils/misc.tsx'
import { haptic } from '#app/utils/shell-bridge.ts'

export type MealDishContext = {
	id: string
	date: string
	label: string | null
	items: Array<{
		id: string
		recipeId: string
		recipeTitle: string
		scaleMultiplier: number
		cooked: boolean
	}>
}

export type MenuDishContext = {
	id: string
	title: string
	items: Array<{
		id: string
		recipeId: string
		recipeTitle: string
		scaleMultiplier: number | null
		note: string | null
	}>
}

export function mealSiblingHref(
	mealId: string,
	item: { id: string; recipeId: string; scaleMultiplier: number },
) {
	const params = new URLSearchParams()
	if (item.scaleMultiplier !== 1) {
		params.set('scale', formatScaleMultiplier(item.scaleMultiplier))
	}
	params.set('mealId', mealId)
	params.set('mealItemId', item.id)
	return `/recipes/${item.recipeId}?${params.toString()}`
}

export function menuSiblingHref(
	menuId: string,
	item: { id: string; recipeId: string; scaleMultiplier: number | null },
) {
	const params = new URLSearchParams()
	if (item.scaleMultiplier != null && item.scaleMultiplier !== 1) {
		params.set('scale', formatScaleMultiplier(item.scaleMultiplier))
	}
	params.set('menuId', menuId)
	params.set('menuItemId', item.id)
	return `/recipes/${item.recipeId}?${params.toString()}`
}

export function findNextUncookedDish(
	mealContext: MealDishContext,
	activeItemId: string,
) {
	if (mealContext.items.length < 2) return null
	const activeIndex = mealContext.items.findIndex(
		(item) => item.id === activeItemId,
	)
	const ordered =
		activeIndex >= 0
			? [
					...mealContext.items.slice(activeIndex + 1),
					...mealContext.items.slice(0, activeIndex),
				]
			: mealContext.items
	return ordered.find((item) => !item.cooked) ?? null
}

export function findActiveMenuItem(
	menuContext: MenuDishContext,
	activeRecipeId: string,
	requestedItemId: string | null,
) {
	return (
		(requestedItemId
			? menuContext.items.find(
					(item) =>
						item.id === requestedItemId && item.recipeId === activeRecipeId,
				)
			: undefined) ??
		menuContext.items.find((item) => item.recipeId === activeRecipeId) ??
		null
	)
}

export function findActiveMealItem(
	mealContext: MealDishContext,
	activeRecipeId: string,
	requestedItemId: string | null,
) {
	return (
		(requestedItemId
			? mealContext.items.find(
					(item) =>
						item.id === requestedItemId && item.recipeId === activeRecipeId,
				)
			: undefined) ??
		mealContext.items.find((item) => item.recipeId === activeRecipeId) ??
		null
	)
}

export function mealItemCookedFetcherKey(itemId: string) {
	return `meal-item-cooked:${itemId}`
}

/**
 * Shared optimistic cooked-state hook so the Recipe primary CTA, bottom finish
 * action, and slim sticky dish switcher stay in sync through one keyed fetcher.
 */
export function useMealItemCooked(
	activeItem: MealDishContext['items'][number] | null,
	{
		showErrorToast = true,
		showToasts,
		onMarkedCooked,
	}: {
		showErrorToast?: boolean
		showToasts?: boolean
		onMarkedCooked?: () => void
	} = {},
) {
	const shouldToast = showToasts ?? showErrorToast
	const onMarkedCookedRef = useRef(onMarkedCooked)
	useLayoutEffect(() => {
		onMarkedCookedRef.current = onMarkedCooked
	})
	const fetcher = useFetcher<{
		status?: string
		cooked?: boolean
		clearedToTry?: boolean
	}>({
		key: activeItem
			? mealItemCookedFetcherKey(activeItem.id)
			: 'meal-item-cooked:none',
	})

	useFetcherSettled(fetcher, (result) => {
		if (!shouldToast) return
		if (!result || result.status !== 'success') {
			toast.error('Couldn’t update cooked status. Try again.', {
				id: 'meal-item-cooked-error',
			})
			return
		}
		if (result.cooked) {
			onMarkedCookedRef.current?.()
			if (result.clearedToTry) {
				toast.success('Marked cooked · removed from To try', {
					id: 'meal-item-cooked-done',
				})
			}
		}
	})

	const optimisticItemId = fetcher.formData?.get('itemId')
	const optimisticCooked =
		activeItem && optimisticItemId === activeItem.id && fetcher.formData
			? fetcher.formData.get('cooked') === 'true'
			: null
	const cooked = activeItem ? (optimisticCooked ?? activeItem.cooked) : false

	function toggleCooked() {
		if (!activeItem) return
		const nextCooked = !cooked
		haptic(cooked ? 'selection' : 'success')
		void fetcher.submit(
			{
				intent: 'setItemCooked',
				itemId: activeItem.id,
				cooked: String(nextCooked),
			},
			{ method: 'POST', action: '/plan' },
		)
	}

	return {
		cooked,
		toggleCooked,
		pending: fetcher.state !== 'idle',
		optimisticItemId:
			typeof optimisticItemId === 'string' ? optimisticItemId : null,
		optimisticCooked:
			typeof optimisticItemId === 'string' && fetcher.formData
				? fetcher.formData.get('cooked') === 'true'
				: null,
	}
}

/**
 * Slim single-row sticky dish switcher rendered on a Recipe opened from a
 * multi-dish Meal on Plan. Switches between sibling Recipes via `replace: true`
 * so Back returns straight to `/plan`, while preserving each dish's scale
 * multiplier and local cooking progress.
 */
function useStickyHeaderTop() {
	const [stickyTop, setStickyTop] = useState<number>(0)

	useLayoutEffect(() => {
		const header = document.querySelector('[data-site-header]')
		if (!header) return
		const measure = () => {
			const rect = header.getBoundingClientRect()
			const isSticky = window.getComputedStyle(header).position === 'sticky'
			setStickyTop(isSticky ? Math.max(0, Math.round(rect.height)) : 0)
		}
		measure()
		const observer = new ResizeObserver(measure)
		observer.observe(header)
		window.addEventListener('resize', measure)
		return () => {
			observer.disconnect()
			window.removeEventListener('resize', measure)
		}
	}, [])

	return stickyTop
}

export function MealDishSwitcher({
	mealContext,
	activeRecipeId,
}: {
	mealContext: MealDishContext
	activeRecipeId: string
}) {
	const location = useLocation()
	const [searchParams] = useSearchParams()
	const requestedItemId = searchParams.get('mealItemId')
	const activeItem = findActiveMealItem(
		mealContext,
		activeRecipeId,
		requestedItemId,
	)
	const { optimisticItemId, optimisticCooked } = useMealItemCooked(activeItem, {
		showToasts: false,
	})
	const navRef = useRef<HTMLElement>(null)
	const stickyTop = useStickyHeaderTop()

	const isCooked = (item: { id: string; cooked: boolean }) =>
		optimisticItemId === item.id && optimisticCooked !== null
			? optimisticCooked
			: item.cooked

	return (
		<nav
			ref={navRef}
			aria-label="Meal dishes"
			data-testid="meal-dish-switcher"
			style={{ top: stickyTop }}
			className="bg-background border-border/60 phone:-mt-4 phone:mb-0 wide:mx-0 wide:px-0 sticky z-30 -mx-4 mb-4 flex items-center border-b px-4 sm:-mx-8 sm:px-8 print:hidden"
		>
			<div className="-mx-1 flex min-w-0 flex-1 [scrollbar-width:none] items-center gap-5 overflow-x-auto px-1 [&::-webkit-scrollbar]:hidden">
				{mealContext.items.map((item) => {
					const active = activeItem
						? item.id === activeItem.id
						: item.recipeId === activeRecipeId
					const cooked = isCooked(item)
					return (
						<Link
							key={item.id}
							to={mealSiblingHref(mealContext.id, item)}
							replace
							state={location.state}
							aria-current={active ? 'page' : undefined}
							className={cn(
								'desktop:min-h-10 focus-visible:ring-ring relative flex min-h-11 shrink-0 items-center gap-1.5 text-sm whitespace-nowrap transition-colors focus-visible:rounded-sm focus-visible:ring-2 focus-visible:outline-none focus-visible:ring-inset',
								active
									? 'text-foreground after:bg-foreground font-semibold after:absolute after:inset-x-0 after:bottom-0 after:h-[1.5px]'
									: 'text-muted-foreground hover:text-foreground font-normal',
							)}
						>
							{cooked ? (
								<Icon
									name="check"
									className={cn(
										'size-3.5 shrink-0',
										active ? 'text-foreground' : 'text-faint',
									)}
								/>
							) : null}
							<span className="max-w-[14rem] truncate">{item.recipeTitle}</span>
							{item.scaleMultiplier !== 1 ? (
								<span className="text-muted-foreground text-xs font-normal tabular-nums">
									{formatScaleMultiplier(item.scaleMultiplier)}×
								</span>
							) : null}
						</Link>
					)
				})}
			</div>
		</nav>
	)
}

/**
 * Slim single-row sticky sibling switcher rendered when a Recipe is opened
 * from a household Menu with 2+ Recipe cards.
 */
export function MenuDishSwitcher({
	menuContext,
	activeRecipeId,
}: {
	menuContext: MenuDishContext
	activeRecipeId: string
}) {
	const location = useLocation()
	const [searchParams] = useSearchParams()
	const requestedItemId = searchParams.get('menuItemId')
	const activeItem = findActiveMenuItem(
		menuContext,
		activeRecipeId,
		requestedItemId,
	)
	const stickyTop = useStickyHeaderTop()

	return (
		<nav
			aria-label="Menu dishes"
			data-testid="menu-dish-switcher"
			style={{ top: stickyTop }}
			className="bg-background border-border/60 phone:-mt-4 phone:mb-0 wide:mx-0 wide:px-0 sticky z-30 -mx-4 mb-4 flex items-center border-b px-4 sm:-mx-8 sm:px-8 print:hidden"
		>
			<div className="-mx-1 flex min-w-0 flex-1 [scrollbar-width:none] items-center gap-5 overflow-x-auto px-1 [&::-webkit-scrollbar]:hidden">
				{menuContext.items.map((item) => {
					const active = activeItem
						? item.id === activeItem.id
						: item.recipeId === activeRecipeId
					return (
						<Link
							key={item.id}
							to={menuSiblingHref(menuContext.id, item)}
							replace
							state={location.state}
							aria-current={active ? 'page' : undefined}
							className={cn(
								'desktop:min-h-10 focus-visible:ring-ring relative flex min-h-11 shrink-0 items-center gap-1.5 text-sm whitespace-nowrap transition-colors focus-visible:rounded-sm focus-visible:ring-2 focus-visible:outline-none focus-visible:ring-inset',
								active
									? 'text-foreground after:bg-foreground font-semibold after:absolute after:inset-x-0 after:bottom-0 after:h-[1.5px]'
									: 'text-muted-foreground hover:text-foreground font-normal',
							)}
						>
							<span className="max-w-[14rem] truncate">{item.recipeTitle}</span>
							{item.scaleMultiplier != null && item.scaleMultiplier !== 1 ? (
								<span className="text-muted-foreground text-xs font-normal tabular-nums">
									{formatScaleMultiplier(item.scaleMultiplier)}×
								</span>
							) : null}
						</Link>
					)
				})}
			</div>
		</nav>
	)
}
