// The rows and controls inside each Shopping horizon.
import { Fragment, type ReactNode } from 'react'
import { ShoppingListItemCard } from '#app/components/shopping-list-item.tsx'
import { Button } from '#app/components/ui/button.tsx'
import { RowCollapse } from '#app/components/ui/row-collapse.tsx'
import {
	useDeleteWithUndo,
	useEnteringRows,
	useHiddenRows,
} from '#app/components/undo-delete.tsx'
import { type useShoppingChecks } from '#app/hooks/use-shopping-checks.tsx'
import { LATER, type ShoppingHorizon } from '#app/utils/shopping-horizon.ts'
import { cn } from '#app/utils/misc.tsx'
import { type PlacedRow } from '#app/utils/shopping-check-order.ts'
import { type PendingShoppingItem } from '#app/hooks/use-pending-shopping-items.ts'

/** A row placed by its check, and the part of Next shop it shows in. */
export type ListedRow = PlacedRow<PendingShoppingItem> & {
	group?: 'to-buy' | 'checked'
}

/**
 * One keyed list, so a row whose check moves it stays the same element (an
 * open editor, menu or swipe stays with it). `checkedHeading` goes before the
 * first checked row.
 */
export function ShoppingItems({
	checks,
	rows,
	voiceAddedNames,
	liveAddedIds,
	moving,
	focusFollows,
	onFocusFollowed,
	checkedHeading,
	checkedCollapsed = false,
	className,
}: {
	rows: ListedRow[]
	checks: ReturnType<typeof useShoppingChecks>
	voiceAddedNames: Set<string>
	liveAddedIds?: ReadonlySet<string>
	/** Whether a row's check is moving it (useCheckMoves). */
	moving: (id: string) => boolean
	/** Rows to give focus back to their check once they have moved. */
	focusFollows?: ReadonlySet<string>
	onFocusFollowed?: (id: string) => void
	checkedHeading?: ReactNode
	checkedCollapsed?: boolean
	className?: string
}) {
	const hidden = useHiddenRows()
	const entering = useEnteringRows()
	const firstChecked = rows.findIndex((row) => row.group === 'checked')
	return (
		<div className={cn('divide-border/40 divide-y', className)}>
			{rows.flatMap(({ item, folding, arriving, group }, index) => [
				...(index === firstChecked && checkedHeading
					? [<Fragment key="checked-heading">{checkedHeading}</Fragment>]
					: []),
				// A deleted row closes its gap, and Undo opens it again. A row
				// its check moves folds the same way, and opens in its new place.
				<RowCollapse
					key={item.id}
					data-shopping-group={group}
					data-checked-collapsed={
						checkedCollapsed && group === 'checked' ? '' : undefined
					}
					hidden={hidden.has(item.id) || folding}
					entering={entering.has(item.id) || arriving}
					instant={(hidden.get(item.id) ?? entering.get(item.id)) === 'instant'}
				>
					<ShoppingListItemCard
						checks={checks}
						item={item}
						isVoiceAdded={voiceAddedNames.has(item.name.toLowerCase().trim())}
						isLiveAdded={liveAddedIds?.has(item.id)}
						moving={moving(item.id)}
						followFocus={focusFollows?.has(item.id)}
						onFocusFollowed={() => onFocusFollowed?.(item.id)}
					/>
				</RowCollapse>,
			])}
		</div>
	)
}

type ClearCheckedProps = {
	/** The checked items on screen whose check is saved. */
	checked: Array<{ id: string }>
	horizon: ShoppingHorizon
	/** Set at the right of the Checked heading, rather than under the list. */
	inHeading?: boolean
	/** Quiet centered button showing the exact count (e.g. "Clear 3 checked items"). */
	showCount?: boolean
}

/**
 * Clears at once, with Undo. The rows go without an animation; only the rows
 * on screen now are sent, so an item checked on the other phone a moment ago
 * stays.
 */
export function ClearCheckedControl({
	checked,
	horizon,
	inHeading = false,
	showCount = false,
}: ClearCheckedProps) {
	const deleteWithUndo = useDeleteWithUndo()
	if (checked.length === 0) return null
	// At most 500 at a time (resources/undo-delete); a tap again clears more.
	const checkedIds = checked.slice(0, 500).map((item) => item.id)
	const sectionLabel = horizon === LATER ? 'Later' : 'Next shop'
	const count = checkedIds.length
	const clear = () =>
		deleteWithUndo({
			key: `clear-checked:${horizon}:${checkedIds.join(',')}`,
			hides: checkedIds,
			style: 'instant',
			message: `Cleared ${count} checked item${count === 1 ? '' : 's'}`,
			what: `the checked item${count === 1 ? '' : 's'}`,
			verb: 'clear',
			// Only rows still checked go: one unchecked on the other phone a
			// moment ago stays.
			request: {
				intent: 'delete-shopping',
				itemIds: checkedIds,
				checkedOnly: true,
			},
		})
	if (inHeading) {
		return (
			<button
				type="button"
				aria-label={`Clear checked items from ${sectionLabel}`}
				onClick={clear}
				// 44px tall; the negative margin ends the words on the content edge.
				className="text-primary text-label -mr-3 ml-auto flex min-h-11 items-center px-3 font-semibold"
			>
				Clear checked
			</button>
		)
	}
	if (showCount) {
		return (
			<div className="mt-4 flex items-center justify-center">
				<Button
					type="button"
					variant="secondary"
					size="sm"
					aria-label={`Clear ${count} checked item${count === 1 ? '' : 's'} from ${sectionLabel}`}
					onClick={clear}
				>
					Clear {count} checked item{count === 1 ? '' : 's'}
				</Button>
			</div>
		)
	}
	return (
		<div className="animate-slide-up-reveal flex items-center justify-center pt-1">
			<Button
				type="button"
				variant="link"
				aria-label={`Clear checked items from ${sectionLabel}`}
				onClick={clear}
				// 44px tall for the thumb; pt-1 above keeps the link where it was.
				className="text-muted-foreground hover:text-foreground min-h-11 px-3 py-0 text-sm underline underline-offset-2"
			>
				Clear checked
			</Button>
		</div>
	)
}
