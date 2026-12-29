import { type RefObject, useEffect, useRef, useState } from 'react'
import { Button } from '#app/components/ui/button.tsx'
import { Icon } from '#app/components/ui/icon.tsx'
import { Input } from '#app/components/ui/input.tsx'
import { ResponsiveOverlay } from '#app/components/ui/responsive-overlay.tsx'
import { scaleAmountKitchen } from '#app/utils/fractions.ts'
import {
	formatScaleMultiplier,
	ScaleMultiplierSchema,
} from '#app/utils/menu-validation.ts'
import {
	convertTemperatures,
	convertToMetric,
} from '#app/utils/metric-conversion.ts'
import { cn } from '#app/utils/misc.tsx'
import {
	formatTargetYieldAmount,
	scaledYield,
} from '#app/utils/target-yield.ts'
import { Chip } from './ui/chip.tsx'

/**
 * Returns true when a Recipe has at least one parseable non-heading ingredient
 * unit or Fahrenheit instruction temperature that `Metric` can actually convert.
 */
export function hasConvertibleUnitsOrTemps(recipe: {
	ingredients: Array<{
		amount?: string | null
		unit?: string | null
		name: string
		isHeading?: boolean
	}>
	instructions: Array<{ content: string }>
}): boolean {
	const hasConvertibleIngredient = recipe.ingredients.some((ingredient) => {
		if (ingredient.isHeading || !ingredient.amount || !ingredient.unit) {
			return false
		}
		const kitchen = scaleAmountKitchen(ingredient.amount, 1, ingredient.unit)
		if (kitchen?.value == null) return false
		return (
			convertToMetric(kitchen.value, ingredient.unit, ingredient.name) !== null
		)
	})
	if (hasConvertibleIngredient) return true
	return recipe.instructions.some(
		(instruction) =>
			convertTemperatures(instruction.content) !== instruction.content,
	)
}

const SCALE_STEP = 0.5
const SCALE_PRESETS = [
	{ value: 0.5, label: '½×' },
	{ value: 1, label: '1×' },
	{ value: 1.5, label: '1½×' },
	{ value: 2, label: '2×' },
] as const
const SCALE_DRAFT_PATTERN = /^(?:0|[1-9]\d{0,2})?(?:[.,]\d{0,2})?$/

function isAllowedScaleDraft(value: string) {
	if (!SCALE_DRAFT_PATTERN.test(value)) return false
	if (value === '' || value.endsWith('.') || value.endsWith(',')) return true
	return Number(value.replace(',', '.')) <= 100
}

type RecipeScaleControlProps = {
	scaleMultiplier: number
	yieldAmount: number | null
	yieldLabel: string | null
	onScaleMultiplierChange: (scaleMultiplier: number) => void
	compact?: boolean
	/** Filled with a function that saves the typed multiplier now. */
	commitRef?: RefObject<(() => void) | null>
}

/**
 * The shared multiplier editor. Recipe pages place the full editor in a
 * popover; compact Meal controls keep the direct input.
 */
export function RecipeScaleControl({
	scaleMultiplier,
	yieldAmount,
	yieldLabel,
	onScaleMultiplierChange,
	compact = false,
	commitRef,
}: RecipeScaleControlProps) {
	const displayedValue = formatScaleMultiplier(scaleMultiplier)
	const [draft, setDraft] = useState(displayedValue)
	// The draft last sent. Closing Scale's sheet saves it and the field may
	// blur straight after, before the parent has taken the value: that blur
	// must not send it again. Editing the draft clears it.
	const sentDraft = useRef<string | null>(null)

	useEffect(() => {
		setDraft(displayedValue)
	}, [displayedValue])

	const parsedDraft = ScaleMultiplierSchema.safeParse(draft)
	const previewMultiplier = parsedDraft.success
		? parsedDraft.data
		: scaleMultiplier
	const previewYield = scaledYield(previewMultiplier, {
		yieldAmount,
		yieldLabel,
	})

	function commit() {
		if (draft.trim() === displayedValue) return
		if (draft === sentDraft.current) return
		const parsed = ScaleMultiplierSchema.safeParse(draft)
		// "1.0" on a 1× Recipe saves nothing, so show the saved form again.
		if (!parsed.success || parsed.data === scaleMultiplier) {
			setDraft(displayedValue)
			return
		}
		sentDraft.current = draft
		onScaleMultiplierChange(parsed.data)
	}
	useEffect(() => {
		if (commitRef) commitRef.current = commit
	})

	function adjustScale(delta: number) {
		const nextMultiplier = Math.round((scaleMultiplier + delta) * 100) / 100
		if (nextMultiplier <= 0 || nextMultiplier > 100) return
		onScaleMultiplierChange(nextMultiplier)
	}

	const input = (
		<label
			className={cn(
				'flex items-center gap-1',
				// The compact field is a quiet 28px fill to the eye, the × inside
				// it; the label around it is 44px to the thumb (a tap on it
				// focuses the field). The field sits above that area, so a tap in
				// it still places the caret.
				compact &&
					"bg-muted/70 focus-within:ring-ring/40 desktop:before:hidden relative h-7 min-w-11 shrink-0 justify-center gap-0.5 rounded-md pr-2 pl-1.5 before:absolute before:inset-x-0 before:-inset-y-2 before:content-[''] focus-within:ring-2",
			)}
		>
			<span className="sr-only">Scale multiplier</span>
			<Input
				type="text"
				inputMode="decimal"
				enterKeyHint="done"
				value={draft}
				onChange={(event) => {
					if (!isAllowedScaleDraft(event.target.value)) return
					sentDraft.current = null
					setDraft(event.target.value)
				}}
				maxLength={6}
				onBlur={commit}
				onKeyDown={(event) => {
					if (event.key === 'Enter') {
						event.preventDefault()
						commit()
					}
				}}
				aria-label="Scale multiplier"
				className={cn(
					'text-center tabular-nums',
					compact
						? cn(
								'relative z-1 h-7 border-0 bg-transparent px-0 text-center text-sm focus-visible:ring-0 focus-visible:ring-offset-0',
								// 1× is the usual; a scaled Recipe reads in ink.
								draft.trim() === '1' && 'text-muted-foreground',
							)
						: 'h-11 w-20 px-2 text-base',
				)}
				// Sized to the value: a phone forces inputs to 16px, where a fixed
				// width clipped "99.75". Digits are tabular, one ch each.
				style={
					compact
						? { width: `calc(${Math.max(draft.length, 2)}ch + 2px)` }
						: undefined
				}
			/>
			<span
				aria-hidden="true"
				className={cn(
					'text-muted-foreground',
					compact ? 'pointer-events-none relative z-1 text-sm' : 'text-sm',
				)}
			>
				×
			</span>
		</label>
	)

	if (compact) return input

	return (
		<div className="space-y-3">
			<div
				role="group"
				aria-label="Scale presets"
				className="grid grid-cols-4 gap-1.5"
			>
				{SCALE_PRESETS.map((preset) => (
					<Chip
						key={preset.value}
						pressed={scaleMultiplier === preset.value}
						tone="tint"
						onClick={() => {
							const formatted = formatScaleMultiplier(preset.value)
							setDraft(formatted)
							sentDraft.current = formatted
							onScaleMultiplierChange(preset.value)
						}}
						className="justify-center px-2 tabular-nums"
					>
						{preset.label}
					</Chip>
				))}
			</div>
			<div
				role="group"
				aria-label="Recipe scale controls"
				className="flex items-center justify-center gap-2"
			>
				<button
					type="button"
					aria-label="Decrease Recipe scale"
					disabled={scaleMultiplier <= SCALE_STEP}
					onClick={() => adjustScale(-SCALE_STEP)}
					className="border-input hover:bg-muted focus-visible:ring-ring flex size-11 shrink-0 items-center justify-center rounded-md border text-xl leading-none focus-visible:ring-2 focus-visible:outline-hidden disabled:opacity-40"
				>
					−
				</button>
				{input}
				<button
					type="button"
					aria-label="Increase Recipe scale"
					disabled={scaleMultiplier >= 100}
					onClick={() => adjustScale(SCALE_STEP)}
					className="border-input hover:bg-muted focus-visible:ring-ring flex size-11 shrink-0 items-center justify-center rounded-md border text-xl leading-none focus-visible:ring-2 focus-visible:outline-hidden disabled:opacity-40"
				>
					+
				</button>
			</div>
			{previewYield ? (
				<p
					data-testid="scale-makes-preview"
					aria-live="polite"
					className="text-muted-foreground text-center text-sm tabular-nums"
				>
					Makes {previewYield.amount} {previewYield.label}
				</p>
			) : null}
		</div>
	)
}

type RecipeIngredientsControlsProps = RecipeScaleControlProps & {
	/**
	 * The page's facts already show the yield on a phone: there the line under
	 * the heading shows only while scaled, with the original beside it.
	 */
	yieldInPhoneFacts?: boolean
	/** The same from md up on a screen, where the facts show beside the photo. */
	yieldInWideFacts?: boolean
	ingredientsExpanded: boolean
	onToggleIngredients: () => void
	useMetric?: boolean
	onToggleMetric?: () => void
}

/**
 * Recipe-page Ingredients heading. Scaling reads as quiet recipe context at
 * rest and reveals the precise editor on demand.
 */
export function RecipeIngredientsControls({
	scaleMultiplier,
	yieldAmount,
	yieldLabel,
	yieldInPhoneFacts = false,
	yieldInWideFacts = false,
	onScaleMultiplierChange,
	ingredientsExpanded,
	onToggleIngredients,
	useMetric,
	onToggleMetric,
}: RecipeIngredientsControlsProps) {
	const targetYield = scaledYield(scaleMultiplier, { yieldAmount, yieldLabel })
	const displayedMultiplier = formatScaleMultiplier(scaleMultiplier)
	const [open, setOpen] = useState(false)
	// The multiplier field saves on blur or Enter. On iOS a tap on a button
	// does not blur it, nor does closing the sheet, so closing saves it.
	const commitRef = useRef<(() => void) | null>(null)
	function handleOpenChange(nextOpen: boolean) {
		if (!nextOpen) commitRef.current?.()
		setOpen(nextOpen)
	}

	const scaleEditor = (
		<>
			<RecipeScaleControl
				scaleMultiplier={scaleMultiplier}
				yieldAmount={yieldAmount}
				yieldLabel={yieldLabel}
				onScaleMultiplierChange={onScaleMultiplierChange}
				commitRef={commitRef}
			/>
			{scaleMultiplier !== 1 ? (
				<button
					type="button"
					onClick={() => onScaleMultiplierChange(1)}
					className="text-primary hover:bg-muted focus-visible:ring-ring mt-2 min-h-11 w-full rounded-md px-2 text-sm font-medium focus-visible:ring-2 focus-visible:outline-hidden"
				>
					Original 1×
				</button>
			) : null}
		</>
	)

	const isScaled = scaleMultiplier !== 1
	const quietInlineControl = (active: boolean) =>
		cn(
			'focus-visible:ring-ring desktop:min-h-8 inline-flex min-h-11 shrink-0 cursor-pointer items-center gap-1 rounded-full px-2.5 text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:outline-hidden print:hidden',
			active
				? 'bg-primary-tint text-primary ring-primary/30 ring-1'
				: 'text-muted-foreground hover:bg-muted hover:text-foreground',
		)

	return (
		<div className="phone:mb-0 mb-4 min-w-0">
			{/* Scale and Metric align on the Ingredients heading baseline and wrap
			    cleanly when a narrow 320px phone cannot fit all three on one line. */}
			<div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5">
				<button
					type="button"
					aria-label="Ingredients"
					className="focus-visible:ring-ring flex min-h-11 min-w-0 items-center gap-1.5 rounded-sm pr-1 focus-visible:ring-2 focus-visible:outline-hidden lg:hidden print:hidden"
					onClick={onToggleIngredients}
					aria-expanded={ingredientsExpanded}
					aria-controls="ingredients-list"
				>
					{/* The chevron trails, so the heading starts on the content edge
					    like Instructions. */}
					<h2 className="text-recipe-section font-serif">Ingredients</h2>
					<Icon
						name="chevron-down"
						size="sm"
						aria-hidden="true"
						className={cn(
							'text-muted-foreground shrink-0 transition-transform',
							!ingredientsExpanded && '-rotate-90',
						)}
					/>
				</button>
				<h2 className="text-recipe-section hidden font-serif lg:block print:block">
					Ingredients
				</h2>

				<div className="-mx-2.5 flex shrink-0 items-center gap-1">
					<ResponsiveOverlay
						open={open}
						onOpenChange={handleOpenChange}
						trigger={
							<button
								type="button"
								aria-label={`Scale ${displayedMultiplier}×`}
								className={quietInlineControl(isScaled)}
							>
								<span>Scale</span>
								<span className="tabular-nums">{displayedMultiplier}×</span>
								<Icon name="chevron-down" size="xs" aria-hidden="true" />
							</button>
						}
						labelledBy="recipe-scale-sheet-title"
						title="Scale this Recipe"
						align="end"
						popoverClassName="w-64 p-3"
					>
						{({ inSheet, close }) => (
							<>
								{!inSheet ? (
									<p className="mb-2 text-sm font-medium">Scale this Recipe</p>
								) : null}
								{scaleEditor}
								{inSheet ? (
									<Button type="button" className="mt-4 w-full" onClick={close}>
										Done
									</Button>
								) : null}
							</>
						)}
					</ResponsiveOverlay>

					{onToggleMetric ? (
						<button
							type="button"
							aria-pressed={Boolean(useMetric)}
							onClick={onToggleMetric}
							className={quietInlineControl(Boolean(useMetric))}
						>
							Metric
						</button>
					) : null}
				</div>
			</div>

			{targetYield ? (
				<p
					aria-live="polite"
					className={cn(
						'text-muted-foreground phone:pb-1 text-label min-w-0 leading-relaxed break-words print:hidden',
						// Out of sight, not out of the page, so a screen reader still
						// hears it change when the Recipe is scaled.
						yieldInPhoneFacts && scaleMultiplier === 1 && 'phone:sr-only',
						yieldInWideFacts && scaleMultiplier === 1 && 'wide:sr-only',
					)}
				>
					<span>
						Makes {targetYield.amount} {targetYield.label}
					</span>
					{scaleMultiplier !== 1 ? (
						<span>
							<span aria-hidden="true"> · </span>
							<span>
								original: {formatTargetYieldAmount(targetYield.original.amount)}
							</span>
						</span>
					) : null}
				</p>
			) : null}
		</div>
	)
}
