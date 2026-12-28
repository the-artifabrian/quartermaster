import { useEffect, useState } from 'react'
import {
	IngredientList,
	type IngredientListIngredient,
} from '#app/components/recipe-ingredient-list.tsx'
import { BottomSheet } from '#app/components/ui/bottom-sheet.tsx'
import { Chip } from '#app/components/ui/chip.tsx'
import { formatScaleMultiplier } from '#app/utils/menu-validation.ts'
import { cn } from '#app/utils/misc.tsx'

/**
 * Mobile-only "ingredients at hand" affordance for mid-cook glances: a quiet
 * text pill that opens the ingredient list as a bottom sheet over the steps,
 * the same sheet as the shopping quick-add. Check-off and scaled
 * amounts work inside; dismiss and you're still on your step.
 */
export function RecipeIngredientsSheet({
	visible,
	checkedCount,
	totalCount,
	ingredients,
	checkedIngredients,
	onToggle,
	ratio,
	recipeId,
	useMetric,
	onToggleMetric,
}: {
	visible: boolean
	checkedCount: number
	totalCount: number
	ingredients: IngredientListIngredient[]
	checkedIngredients: Set<string>
	onToggle: (id: string) => void
	ratio: number
	recipeId: string
	useMetric?: boolean
	onToggleMetric?: () => void
}) {
	const [open, setOpen] = useState(false)

	useEffect(() => {
		setOpen(false)
	}, [recipeId])

	const scaleLabel =
		ratio !== 1 ? `Scaled ${formatScaleMultiplier(ratio)}×` : null

	return (
		<div className="lg:hidden print:hidden">
			{/* Stays mounted under the sheet so focus can come back to it, and
			    comes before it so the leaving sheet slides over it. */}
			{visible && (
				<button
					type="button"
					// Hidden while another sheet is open (tailwind.css).
					data-floating-ingredients=""
					onClick={() => setOpen(true)}
					className={cn(
						'bg-card text-foreground shadow-warm-lg border-border/60 fixed bottom-(--floating-ingredients-bottom) left-4 z-50 flex h-11 items-center gap-1.5 rounded-full border px-4 text-sm font-medium transition-[scale] duration-150 ease-(--ease-micro) active:scale-95',
						open && 'hidden',
					)}
				>
					Ingredients
					<span className="text-muted-foreground text-label tabular-nums">
						· {checkedCount}/{totalCount}
					</span>
				</button>
			)}
			<BottomSheet
				open={open}
				onClose={() => setOpen(false)}
				labelledBy="ingredients-sheet-title"
				title="Ingredients"
				description={scaleLabel ?? undefined}
			>
				{onToggleMetric ? (
					<div className="border-border/40 mb-2 flex items-center justify-end border-b pb-2.5">
						<Chip
							pressed={Boolean(useMetric)}
							tone="tint"
							onClick={onToggleMetric}
							className={cn(
								'shrink-0',
								!useMetric && 'text-muted-foreground font-normal',
							)}
						>
							Metric
						</Chip>
					</div>
				) : null}
				<IngredientList
					ingredients={ingredients}
					checkedIngredients={checkedIngredients}
					onToggle={onToggle}
					ratio={ratio}
					recipeId={recipeId}
					useMetric={useMetric}
				/>
			</BottomSheet>
		</div>
	)
}
