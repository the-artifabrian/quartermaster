import { PushLink } from './push-link.tsx'

export function formatGuestCount(count?: number | null): string | null {
	if (!count || count <= 0) return null
	return count === 1 ? '1 guest' : `${count} guests`
}

type MenuCardProps = {
	id: string
	title: string
	description?: string | null
	defaultGuestCount?: number | null
	recipes?: Array<{ title: string }>
}

export function MenuCard({
	id,
	title,
	description,
	defaultGuestCount,
	recipes = [],
}: MenuCardProps) {
	// The line under the title counts the Recipes and gives the description, or
	// names the Recipes when there is no description.
	const count = recipes.length
	const recipeNames = recipes.map((recipe) => recipe.title).join(', ')
	const summary = description || recipeNames
	const guestLabel = formatGuestCount(defaultGuestCount)
	return (
		<PushLink
			to={`/recipes/menus/${id}`}
			// Outside the iOS app too: a cross-fade.
			viewTransition
			className="group active:bg-muted/40 md:border-border/50 md:hover:bg-muted/30 flex flex-row items-center gap-3.5 px-4 py-2.5 transition-colors max-md:min-h-[73px] sm:px-8 md:flex-col md:items-stretch md:gap-0 md:border-b md:px-0 md:py-4"
		>
			{/* Menus carry no imagery and sit flat with hairline dividers. */}
			<div className="flex min-w-0 flex-1 flex-col justify-center md:justify-start">
				<div className="flex items-baseline gap-3">
					<h3 className="text-list-name min-w-0 flex-1 font-medium">
						<span className="line-clamp-3 md:line-clamp-2">{title}</span>
					</h3>
					{guestLabel ? (
						<span className="text-muted-foreground text-label shrink-0 tabular-nums md:hidden">
							{defaultGuestCount}
							<span className="sr-only">
								{' '}
								{defaultGuestCount === 1 ? 'guest' : 'guests'}
							</span>
						</span>
					) : null}
				</div>

				{count > 0 || summary ? (
					<p
						data-menu-meta=""
						className="text-muted-foreground mt-[3px] flex min-w-0 gap-2 text-sm leading-snug md:hidden"
					>
						{count > 0 ? (
							<span className="shrink-0 font-semibold">
								{count} {count === 1 ? 'Recipe' : 'Recipes'}
							</span>
						) : null}
						{summary ? (
							<span className="min-w-0 truncate">{summary}</span>
						) : null}
					</p>
				) : null}

				{summary ? (
					<p className="text-muted-foreground hidden md:mt-1 md:line-clamp-2 md:block md:text-sm">
						{summary}
					</p>
				) : null}

				{count > 0 || guestLabel ? (
					<div className="text-muted-foreground text-label mt-auto hidden items-center gap-x-1.5 pt-2 md:flex">
						{count > 0 ? (
							<span className="font-semibold">
								{count} {count === 1 ? 'Recipe' : 'Recipes'}
							</span>
						) : null}
						{count > 0 && guestLabel ? <span aria-hidden="true">·</span> : null}
						{guestLabel ? (
							<span className="tabular-nums">{guestLabel}</span>
						) : null}
					</div>
				) : null}
			</div>
		</PushLink>
	)
}
