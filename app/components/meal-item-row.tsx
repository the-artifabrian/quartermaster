import { type ReactNode } from 'react'
import { useFetcher } from 'react-router'
import { toast } from 'sonner'
import { RecipeScaleControl } from '#app/components/recipe-scale-control.tsx'
import { useDeleteWithUndo } from '#app/components/undo-delete.tsx'
import { Button } from '#app/components/ui/button.tsx'
import { CheckCircle } from '#app/components/ui/check-circle.tsx'
import { Icon } from '#app/components/ui/icon.tsx'
import { useFetcherSettled } from '#app/hooks/use-fetcher-settled.ts'
import { groupSnapshotEntries } from '#app/utils/menu-snapshot.ts'
import { formatScaleMultiplier } from '#app/utils/menu-validation.ts'
import { cn } from '#app/utils/misc.tsx'
import { haptic } from '#app/utils/shell-bridge.ts'
import {
	type MealLayout,
	type PlanMeal,
	type PlanMealItem,
	type PlanMealNote,
} from './meal-card.tsx'
import { PushLink } from './push-link.tsx'

/**
 * In the agenda a Meal's rows share two left edges: the cooked circle (and
 * the icon of a note row) on the content edge, and every title 32px in. On
 * paper the circle keeps its room, unseen, so the titles keep that edge.
 */
export const COOKED_TOGGLE =
	'-ml-3 -mr-2 flex min-h-11 min-w-11 shrink-0 items-center justify-center desktop:mx-0 desktop:-ml-1 desktop:min-h-0 desktop:min-w-0 desktop:p-1 print:invisible'

/**
 * The agenda's controls column: two fixed slots after the scale field, the
 * same width on every row of the week, so the scale fields share one edge
 * and the trash, the + and the dots line up down the week. The dots take the
 * last slot, with the trash under them, and the + the one before. The last
 * glyph ends on the content edge. On a touch screen the slots sit 12px apart,
 * so 44px tap areas meet without overlapping. Paper leaves the column out.
 */
export const AGENDA_CONTROLS =
	'grid shrink-0 grid-cols-[repeat(2,2rem)] items-center gap-x-3 -mr-[9px] desktop:grid-cols-[repeat(2,1.5rem)] desktop:gap-x-1.5 desktop:-mr-[5px] print:hidden'

/**
 * An icon button in the agenda's controls column: 24px to the eye with a
 * mouse and 32px on a touch screen, where a pseudo-element takes taps 44px
 * around it without growing the row.
 */
export const AGENDA_ICON_BUTTON =
	"text-muted-foreground hover:text-foreground active:bg-muted relative flex size-8 items-center justify-center rounded transition-colors before:absolute before:-inset-1.5 before:content-[''] desktop:size-6 desktop:before:hidden"

/**
 * On a phone's day the cooked circle ends each dish row: its 44px tap box
 * hangs 10px into the gutter, so the 24px circle ends on the content edge.
 * Plan is the one screen whose check sits at the right (DESIGN_SYSTEM, Plan).
 */
export const DAY_COOKED_TOGGLE =
	'group/cooked -mr-2.5 flex size-11 shrink-0 items-center justify-center'

export function MultiplierControl({ item }: { item: PlanMealItem }) {
	const fetcher = useFetcher()
	const submitted = fetcher.formData?.get('multiplier')
	const shownMultiplier =
		typeof submitted === 'string'
			? Number(submitted.replace(',', '.'))
			: item.scaleMultiplier
	return (
		<RecipeScaleControl
			scaleMultiplier={shownMultiplier}
			yieldAmount={item.recipe?.yieldAmount ?? null}
			yieldLabel={item.recipe?.yieldLabel ?? null}
			compact
			onScaleMultiplierChange={(scaleMultiplier) => {
				void fetcher.submit(
					{
						intent: 'setItemMultiplier',
						itemId: item.id,
						multiplier: formatScaleMultiplier(scaleMultiplier),
					},
					{ method: 'POST' },
				)
			}}
		/>
	)
}

export function ItemRow({
	item,
	showRemove,
	layout,
	withPhoto,
	mealId,
	controls,
	dayControls,
	onRemove,
}: {
	item: PlanMealItem
	showRemove: boolean
	layout: MealLayout
	/** On a phone's day: the dish of a Dinner showing its photo. */
	withPhoto: boolean
	/** Present for every linked Meal item, to hand off to the Recipe view / switcher. */
	mealId?: string
	/** In the agenda: the Meal's + and dots, on its first dish row. */
	controls?: ReactNode
	/** On a phone's day: inline + and dots for a single-dish unlabeled Meal. */
	dayControls?: ReactNode
	/** In the agenda: called once the trash has removed the dish. */
	onRemove?: () => void
}) {
	const cookedFetcher = useFetcher<{
		status: 'success' | 'gone' | 'error'
		offline?: boolean
	}>()
	const deleteWithUndo = useDeleteWithUndo()
	const day = layout === 'day'

	useFetcherSettled(cookedFetcher, (data) => {
		if (data?.status === 'gone') {
			toast.info('That dish was just removed.')
			return
		}
		if (data?.status === 'error') {
			toast.error(
				data.offline
					? `You’re offline, so ${item.recipeTitle} wasn’t updated.`
					: `Couldn’t update ${item.recipeTitle}. Try again.`,
			)
		}
	})

	// Optimistic cooked state while the toggle is in flight. It reads the
	// submitted target value, so repeat taps each show their own state.
	const isCooked = cookedFetcher.formData
		? cookedFetcher.formData.get('cooked') === 'true'
		: item.cooked

	const missing = item.recipe == null

	// Each Recipe item has its own cooked state.
	const cookedToggle = (
		<cookedFetcher.Form
			method="POST"
			className="shrink-0"
			// Marking cooked lands like a done task; unmarking just ticks.
			onSubmit={() => haptic(isCooked ? 'selection' : 'success')}
		>
			<input type="hidden" name="intent" value="setItemCooked" />
			<input type="hidden" name="itemId" value={item.id} />
			{/* The target value, not a server-side flip, so double-taps and
			    two people toggling at once stay last-write-wins. */}
			<input type="hidden" name="cooked" value={String(!isCooked)} />
			<button
				type="submit"
				className={day ? DAY_COOKED_TOGGLE : COOKED_TOGGLE}
				aria-label={
					isCooked
						? `Mark ${item.recipeTitle} not cooked`
						: `Mark ${item.recipeTitle} cooked`
				}
			>
				<CheckCircle
					checked={isCooked}
					className={cn(
						'group-active/cooked:scale-[0.97]',
						!day && 'size-5',
						!isCooked &&
							(day
								? 'group-hover/cooked:border-primary'
								: 'hover:border-primary'),
					)}
				/>
			</button>
		</cookedFetcher.Form>
	)

	const title = (
		<h4
			className={cn(
				'flex min-w-0 flex-1 font-medium',
				day && withPhoto ? 'text-dish-photo' : 'text-dish',
				// A cooked dish fades only its text, on the page or a card.
				// Faint is too light on today's tint in the desktop week.
				isCooked &&
					'text-faint [[data-tinted]_&]:text-muted-foreground line-through',
			)}
		>
			{item.recipe ? (
				<PushLink
					to={(() => {
						const params = new URLSearchParams()
						if (item.scaleMultiplier !== 1) {
							params.set('scale', formatScaleMultiplier(item.scaleMultiplier))
						}
						if (mealId) {
							params.set('mealId', mealId)
							params.set('mealItemId', item.id)
						}
						const query = params.toString()
						return query
							? `/recipes/${item.recipe.id}?${query}`
							: `/recipes/${item.recipe.id}`
					})()}
					className={cn(
						'flex min-h-11 min-w-0 items-center hover:underline',
						day ? 'py-1.5' : 'desktop:inline desktop:min-h-0',
						!isCooked && 'text-foreground',
					)}
					onClick={(e) => e.stopPropagation()}
				>
					{/* A long word breaks rather than widen the page. */}
					<span
						className={cn('min-w-11 wrap-anywhere', !day && 'line-clamp-2')}
					>
						{item.recipeTitle}
					</span>
				</PushLink>
			) : (
				<span
					className={cn(
						'text-muted-foreground min-w-0 wrap-anywhere',
						day ? 'py-1.5' : 'line-clamp-2',
					)}
				>
					{item.recipeTitle}
				</span>
			)}
		</h4>
	)

	const scale = missing ? (
		<p className="text-muted-foreground shrink-0 text-xs">Recipe deleted</p>
	) : (
		<MultiplierControl item={item} />
	)

	// Remove item: at once, with Undo.
	const remove = showRemove ? (
		<Button
			type="button"
			size="sm"
			variant="ghost"
			className={cn(
				day
					? 'text-foreground-destructive hover:text-foreground-destructive size-11 shrink-0 p-0'
					: // In the agenda the trash is quiet until a pointer or the
						// keyboard reaches it.
						cn(
							AGENDA_ICON_BUTTON,
							'hover:text-foreground-destructive focus-visible:text-foreground-destructive p-0',
							'col-start-2',
						),
			)}
			aria-label={`Remove ${item.recipeTitle} from this Meal`}
			onClick={() => {
				deleteWithUndo({
					key: `meal-item:${item.id}`,
					hides: [item.id],
					message: `Removed ${item.recipeTitle}`,
					what: item.recipeTitle,
					verb: 'remove',
					request: { intent: 'delete-meal-item', itemId: item.id },
				})
				onRemove?.()
			}}
		>
			<Icon name="trash" className="size-3.5" />
		</Button>
	) : null

	const note = item.note ? (
		<p className="text-muted-foreground text-xs leading-snug break-words">
			{item.note}
		</p>
	) : null

	if (day) {
		const hasSubRow = missing || Boolean(remove) || Boolean(dayControls)
		// On phone, give the dish title the full row width (beside only the
		// cooked circle at the right edge under the thumb). Secondary controls
		// (scale, destructive remove, single-dish + / dots) sit in a quiet row
		// underneath with Remove pushed away from the scale input.
		return (
			<div>
				<div className="flex items-center gap-2">
					{title}
					{cookedToggle}
				</div>
				{note}
				{hasSubRow ? (
					<div className="mt-0.5 flex min-h-11 items-center gap-2">
						{scale}
						<div className="ml-auto flex items-center gap-1">
							{remove}
							{dayControls}
						</div>
					</div>
				) : (
					<div className="mt-0.5 flex min-h-11 items-center">{scale}</div>
				)}
			</div>
		)
	}

	return (
		<div className="flex items-center gap-2">
			{cookedToggle}

			{/* Title + multiplier share one line, the multiplier trailing, so
			    each is 44px tall to a finger without the row growing; stacked,
			    two 44px targets would not fit. */}
			<div className="min-w-0 flex-1">
				<div className="flex min-w-0 items-center gap-2">
					{title}
					{missing ? (
						scale
					) : (
						<div className="contents print:hidden">{scale}</div>
					)}
					{/* Paper prints a scale other than 1× as text in place of the
					    field. */}
					{!missing && item.scaleMultiplier !== 1 ? (
						<span className="text-muted-foreground hidden shrink-0 text-sm tabular-nums print:inline">
							{formatScaleMultiplier(item.scaleMultiplier)}×
						</span>
					) : null}
				</div>
				{note}
			</div>

			{/* Every row keeps the column, with or without anything in it, so
			    the scale fields of the week line up. */}
			<div className={AGENDA_CONTROLS}>
				{remove}
				{controls}
			</div>
		</div>
	)
}

/**
 * A frozen snapshot note card: read-only text plus its ordinary
 * Shopping lines, compact enough for the planner's day columns.
 */
export function NoteRow({ note }: { note: PlanMealNote }) {
	return (
		<div className="text-muted-foreground flex items-start gap-3">
			<span className="flex w-5 shrink-0 justify-center pt-0.5">
				<Icon name="pencil-2" className="size-3.5" />
			</span>
			<div className="min-w-0 flex-1">
				<p className="text-[13px] leading-snug break-words whitespace-pre-wrap">
					{note.text}
				</p>
				{note.shoppingLines.length > 0 ? (
					<ul className="mt-1 space-y-0.5">
						{note.shoppingLines.map((line) => (
							<li key={line.id} className="flex items-baseline gap-1 text-xs">
								<Icon name="cart" className="size-3 shrink-0 translate-y-px" />
								<span className="min-w-0 break-words">{line.name}</span>
								{line.quantity || line.unit ? (
									<span className="shrink-0 tabular-nums">
										{[line.quantity, line.unit].filter(Boolean).join(' ')}
									</span>
								) : null}
							</li>
						))}
					</ul>
				) : null}
			</div>
		</div>
	)
}

export type MealRow =
	| { kind: 'heading'; key: string; name: string }
	| { kind: 'recipe'; key: string; item: PlanMealItem }
	| { kind: 'note'; key: string; note: PlanMealNote }

/**
 * Frozen sections first, each heading followed by its Recipe and note cards
 * interleaved by their shared order. Then unsectioned items: everything
 * planner-created, plus Recipes added to a snapshot Meal later. Empty frozen
 * sections stay stored but render nothing.
 */
export function buildMealRows(meal: PlanMeal): MealRow[] {
	const rows: MealRow[] = []
	for (const group of groupSnapshotEntries(
		meal.sections,
		meal.items,
		meal.noteItems,
	)) {
		if (group.entries.length === 0) continue
		if (group.name) {
			rows.push({ kind: 'heading', key: group.id, name: group.name })
		}
		rows.push(
			...group.entries.map((entry) =>
				entry.kind === 'recipe'
					? { kind: 'recipe' as const, key: entry.item.id, item: entry.item }
					: { kind: 'note' as const, key: entry.item.id, note: entry.item },
			),
		)
	}
	rows.push(
		...meal.items
			.filter((item) => item.sectionId == null)
			.map((item) => ({ kind: 'recipe' as const, key: item.id, item })),
		// Unsectioned notes have no write path today; render any rather than
		// silently hiding stored content.
		...meal.noteItems
			.filter((note) => note.sectionId == null)
			.map((note) => ({ kind: 'note' as const, key: note.id, note })),
	)
	return rows
}
