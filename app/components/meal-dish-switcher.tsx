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

function siblingHref(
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

/**
 * Slim top pill bar rendered on a Recipe opened from a multi-dish Meal on Plan.
 * Switches between sibling Recipes via `replace: true` so Back returns
 * straight to `/plan`, while preserving each dish's scale multiplier and
 * local cooking progress.
 */
export function MealDishSwitcher({
	mealContext,
	activeRecipeId,
}: {
	mealContext: MealDishContext
	activeRecipeId: string
}) {
	const location = useLocation()
	const [searchParams] = useSearchParams()
	const cookedFetcher = useFetcher<{ status?: string }>()
	const requestedItemId = searchParams.get('mealItemId')
	const activeItem =
		(requestedItemId
			? mealContext.items.find(
					(item) =>
						item.id === requestedItemId && item.recipeId === activeRecipeId,
				)
			: undefined) ??
		mealContext.items.find((item) => item.recipeId === activeRecipeId)

	useFetcherSettled(cookedFetcher, (result) => {
		if (!result || result.status !== 'success') {
			toast.error('Couldn’t update cooked status. Try again.')
		}
	})

	const optimisticItemId = cookedFetcher.formData?.get('itemId')
	const optimisticCooked =
		typeof optimisticItemId === 'string' && cookedFetcher.formData
			? cookedFetcher.formData.get('cooked') === 'true'
			: null

	const isCooked = (item: { id: string; cooked: boolean }) =>
		optimisticItemId === item.id && optimisticCooked !== null
			? optimisticCooked
			: item.cooked

	const activeCooked = activeItem ? isCooked(activeItem) : false

	return (
		<nav
			aria-label="Meal dishes"
			data-testid="meal-dish-switcher"
			className="border-border/60 mb-4 flex flex-col items-stretch gap-2 border-b pb-3 sm:flex-row sm:items-center print:hidden"
		>
			<div className="-m-1 flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto p-1">
				{mealContext.items.map((item) => {
					const active = activeItem
						? item.id === activeItem.id
						: item.recipeId === activeRecipeId
					const cooked = isCooked(item)
					return (
						<Link
							key={item.id}
							to={siblingHref(mealContext.id, item)}
							replace
							state={location.state}
							aria-current={active ? 'page' : undefined}
							className={cn(
								'desktop:min-h-9 flex min-h-11 shrink-0 items-center gap-1.5 rounded-full border px-3.5 text-sm whitespace-nowrap transition-colors',
								active
									? 'border-primary/30 bg-primary-tint text-primary font-medium'
									: 'border-border bg-card text-foreground hover:bg-muted',
								cooked && !active && 'text-muted-foreground',
							)}
						>
							{cooked ? (
								<Icon name="check" className="text-primary size-3.5 shrink-0" />
							) : null}
							<span className="max-w-[14rem] truncate">{item.recipeTitle}</span>
							{item.scaleMultiplier !== 1 ? (
								<span className="text-muted-foreground text-xs tabular-nums">
									{formatScaleMultiplier(item.scaleMultiplier)}×
								</span>
							) : null}
						</Link>
					)
				})}
			</div>

			{activeItem ? (
				<button
					type="button"
					aria-pressed={activeCooked}
					aria-label={
						activeCooked
							? `Mark ${activeItem.recipeTitle} not cooked`
							: `Mark ${activeItem.recipeTitle} cooked`
					}
					onClick={() => {
						haptic(activeCooked ? 'selection' : 'success')
						void cookedFetcher.submit(
							{
								intent: 'setItemCooked',
								itemId: activeItem.id,
								cooked: String(!activeCooked),
							},
							{ method: 'POST', action: '/plan' },
						)
					}}
					className={cn(
						'desktop:min-h-9 flex min-h-11 shrink-0 items-center justify-center gap-1.5 self-start rounded-full border px-3.5 text-sm font-medium whitespace-nowrap transition-colors sm:self-auto',
						activeCooked
							? 'border-primary/30 bg-primary-tint text-primary'
							: 'border-border bg-card text-foreground hover:bg-muted',
					)}
				>
					{activeCooked ? (
						<Icon name="check" className="size-3.5 shrink-0" />
					) : null}
					{activeCooked ? 'Cooked' : 'Mark cooked'}
				</button>
			) : null}
		</nav>
	)
}
