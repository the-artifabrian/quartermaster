import { Link } from 'react-router'
import { PushLink } from './push-link.tsx'
import { RecipeThumb } from '#app/components/recipe-selector.tsx'
import { Icon } from '#app/components/ui/icon.tsx'
import { scaledYieldLabel } from '#app/utils/ingredient-plural.ts'
import { formatScaleMultiplier } from '#app/utils/menu-validation.ts'
import {
	formatTargetYieldAmount,
	getTypedYield,
	scaleMultiplierToTargetYield,
} from '#app/utils/target-yield.ts'

export function MenuContents({
	menu,
	sharedMenuId,
}: {
	menu: {
		id?: string
		sections: Array<{
			id: string
			name: string | null
			items: MenuDetailItem[]
		}>
	}
	sharedMenuId?: string
}) {
	return (
		<div className="mt-8 space-y-8">
			{menu.sections
				// An empty unnamed section stays quietly out of the way once
				// named sections carry the menu.
				.filter(
					(section) =>
						section.name !== null ||
						section.items.length > 0 ||
						menu.sections.length === 1,
				)
				.map((section) => (
					<section key={section.id}>
						{/* The unnamed section stays headingless */}
						{section.name ? (
							<h2 className="border-border phone:pb-2 wide:pb-2 wide:mb-1 text-recipe-section mb-1 border-b pb-1.5 font-serif print:md:mb-3">
								{section.name}
							</h2>
						) : null}
						{section.items.length === 0 ? (
							section.name ? (
								<p className="text-muted-foreground phone:mt-3 text-label">
									Nothing in this section yet.
								</p>
							) : (
								// On a screen the line sits on the page, without the box;
								// a printed page 768px or wider keeps the box.
								<p className="text-muted-foreground border-border/60 phone:border-0 phone:px-0 wide:border-0 wide:px-0 rounded-lg border-2 border-dashed px-4 py-8 text-center text-base">
									Nothing on this Menu yet.
								</p>
							)
						) : (
							<ul className="max-md:divide-border/40 wide:divide-border/40 wide:divide-y wide:[&>li:has(+[data-menu-note])]:border-transparent max-md:divide-y print:md:space-y-2">
								{section.items.map((item) =>
									item.kind === 'note' ? (
										<MenuNoteCard key={item.id} item={item} />
									) : (
										<MenuRecipeCard
											key={item.id}
											item={item}
											menuId={sharedMenuId ? undefined : menu.id}
											sharedMenuId={sharedMenuId}
										/>
									),
								)}
							</ul>
						)}
					</section>
				))}
		</div>
	)
}

type MenuDetailItem = {
	id: string
	kind: string
	recipeTitle: string | null
	scaleMultiplier: number | null
	note: string | null
	recipe: {
		id: string
		title: string
		yieldAmount: number | null
		yieldLabel: string | null
		image: { objectKey: string } | null
	} | null
	shoppingLines: Array<{
		id: string
		name: string
		quantity: string | null
		unit: string | null
	}>
}

/**
 * A note card (drinks, shared prep, serving reminders) with its ordinary
 * Shopping lines listed underneath.
 */
function MenuNoteCard({ item }: { item: MenuDetailItem }) {
	return (
		<li
			data-menu-note=""
			// From 768px a note sits on a quiet tint that reaches into the gutter,
			// so its text keeps the rows' edge; the hairlines either side go.
			// A printed page 768px or wider keeps the card.
			className="print:md:border-border/60 print:md:bg-card wide:bg-muted/55 wide:-mx-3 wide:my-2 wide:rounded-lg wide:border-transparent wide:p-3 min-w-0 py-3.5 print:md:rounded-lg print:md:border print:md:p-3"
		>
			<p className="min-w-0 text-[1.0625rem] leading-relaxed break-words whitespace-pre-wrap">
				{item.note}
			</p>
			{item.shoppingLines.length > 0 ? (
				<ul className="phone:space-y-1 mt-1.5 space-y-0.5">
					{item.shoppingLines.map((line) => {
						const quantity = [line.quantity, line.unit]
							.filter(Boolean)
							.join(' ')
						return (
							<li
								key={line.id}
								className="text-muted-foreground text-label flex items-baseline gap-1.5"
							>
								<Icon
									name="cart"
									size="xs"
									className="shrink-0 translate-y-px"
								/>
								<span className="min-w-0 break-words">
									{line.name}
									{quantity ? (
										<span className="tabular-nums"> · {quantity}</span>
									) : null}
								</span>
							</li>
						)
					})}
				</ul>
			) : null}
		</li>
	)
}

function MenuRecipeCard({
	item,
	menuId,
	sharedMenuId,
}: {
	item: MenuDetailItem
	menuId?: string
	sharedMenuId?: string
}) {
	const title = item.recipe?.title ?? item.recipeTitle ?? 'Recipe'
	const recipeYield = item.recipe ? getTypedYield(item.recipe) : null
	const derivedTarget =
		item.scaleMultiplier != null
			? scaleMultiplierToTargetYield(item.scaleMultiplier, recipeYield)
			: null
	// Multiplier remains the shared quantity vocabulary, but 1× is the default
	// and reads as noise on every row, so only a real scale shows the prefix.
	const scaledPrefix =
		item.scaleMultiplier != null && item.scaleMultiplier !== 1
			? `${formatScaleMultiplier(item.scaleMultiplier)}×`
			: null
	const madeYield =
		item.scaleMultiplier != null && recipeYield && derivedTarget != null
			? `makes ${formatTargetYieldAmount(derivedTarget)} ${scaledYieldLabel(recipeYield.label, derivedTarget, item.scaleMultiplier)}`
			: null
	const quantity = [scaledPrefix, madeYield].filter(Boolean).join(' · ') || null

	const content = (
		<>
			{item.recipe ? (
				<RecipeThumb
					title={title}
					image={item.recipe.image}
					className="wide:size-11 max-md:size-11"
				/>
			) : (
				<span className="bg-muted/70 wide:size-11 flex size-9 shrink-0 items-center justify-center rounded-md max-md:size-11">
					<Icon
						name="question-mark-circled"
						className="text-muted-foreground size-4"
					/>
				</span>
			)}
			{/* A screen stacks the lines under the name: the quantity, then the
			    note. A printed page puts the quantity at the right of the row
			    from 640px. */}
			<div className="phone:flex phone:flex-col wide:flex wide:flex-col min-w-0 flex-1 print:sm:flex print:sm:items-center print:sm:gap-3">
				{/* `contents` on a plain div, so on a phone the name, the note
				    and the quantity are one column and `order` can put the
				    quantity above the note. The DOM keeps the note first, as
				    the wider row reads. */}
				<div className="phone:contents wide:contents min-w-0 flex-1">
					<p className="phone:order-1 wide:order-1 text-item-name line-clamp-2 min-w-0 leading-(--text-item-name--line-height) font-medium break-words">
						{title}
					</p>
					{item.recipe ? null : (
						<p className="text-foreground-destructive phone:order-2 wide:order-2 text-label mt-0.5">
							{sharedMenuId
								? 'Recipe unavailable'
								: 'This Recipe isn’t in your Recipes any more. Edit the Menu to replace or remove it.'}
						</p>
					)}
					{item.note ? (
						<p className="text-muted-foreground phone:order-4 phone:break-words wide:order-4 wide:break-words text-label mt-0.5 leading-snug">
							{item.note}
						</p>
					) : null}
				</div>
				{quantity ? (
					<span className="text-muted-foreground phone:order-3 phone:mt-0.5 wide:order-3 wide:mt-0.5 text-label mt-1 block leading-snug font-normal tabular-nums print:sm:mt-0 print:sm:shrink-0">
						{quantity}
					</span>
				) : null}
			</div>
		</>
	)

	if (item.recipe) {
		const RecipeLink = sharedMenuId ? Link : PushLink
		const householdParams = new URLSearchParams()
		if (item.scaleMultiplier != null && item.scaleMultiplier !== 1) {
			householdParams.set('scale', formatScaleMultiplier(item.scaleMultiplier))
		}
		if (menuId) {
			householdParams.set('menuId', menuId)
			householdParams.set('menuItemId', item.id)
		}
		const householdQs = householdParams.toString()
		return (
			<li>
				{/* A shared Menu's Recipes open without the nav bar. */}
				<RecipeLink
					to={
						sharedMenuId
							? `/share/menus/${sharedMenuId}/recipes/${item.id}`
							: householdQs
								? `/recipes/${item.recipe.id}?${householdQs}`
								: `/recipes/${item.recipe.id}`
					}
					// From 768px the row's hover reaches 12px into the gutter, so
					// the photo stays on the content edge. A printed page 768px
					// or wider keeps the card.
					className="active:bg-muted/40 print:md:border-border/60 print:md:bg-card wide:hover:bg-muted/40 phone:min-h-14 phone:py-2 wide:-mx-3 wide:min-h-14 wide:rounded-lg wide:px-3 wide:py-2 flex items-center gap-3.5 py-3 transition-colors print:md:rounded-lg print:md:border print:md:p-3"
				>
					{content}
				</RecipeLink>
			</li>
		)
	}
	return (
		<li className="print:md:border-border/60 print:md:bg-muted/30 phone:min-h-14 phone:py-2 wide:min-h-14 wide:py-2 flex items-center gap-3.5 py-3 print:md:rounded-lg print:md:border print:md:border-dashed print:md:p-3">
			{content}
		</li>
	)
}
