import { Img } from 'openimg/react'
import { type RefObject, useEffect, useRef, useState } from 'react'
import { useViewTransitionState } from 'react-router'
import { PushLink } from './push-link.tsx'
import { formatDuration } from '#app/utils/format-duration.ts'
import { IMG_SIZES } from '#app/utils/image-route.ts'
import { cn } from '#app/utils/misc.tsx'
import { Icon } from './ui/icon.tsx'

type RecipeCardProps = {
	id: string
	title: string
	description?: string | null
	imageObjectKey?: string | null
	totalTime?: number | null
	showUnknownTime?: boolean
	isFavorite?: boolean
	toTry?: boolean
}

export function RecipeCard({
	id,
	title,
	description,
	imageObjectKey,
	totalTime,
	showUnknownTime = false,
	isFavorite,
	toTry,
}: RecipeCardProps) {
	const to = `/recipes/${id}`
	// True while this card's Recipe page slides in or out; the image moves
	// between the card and the page.
	const isTransitioning = useViewTransitionState(to)
	const nameRef = useRef<HTMLSpanElement>(null)
	const hasStatusIcon = Boolean(isFavorite)
	const iconsClipped = useClipped(nameRef, hasStatusIcon)
	const phoneTime =
		totalTime != null
			? formatDuration(totalTime)
			: showUnknownTime
				? 'Time unknown'
				: null
	const hasPhoneMeta = Boolean(toTry || phoneTime || description)
	const hasDesktopFooter = Boolean(phoneTime || isFavorite || toTry)

	return (
		<PushLink
			to={to}
			// Outside the iOS app too: a cross-fade.
			viewTransition
			// On a phone a row: the name, the time and description under it, the
			// photo at the right. Wider, a card with the image on top.
			className="group active:bg-muted/40 md:border-border/60 md:bg-card md:text-card-foreground md:hover:border-primary/30 md:active:bg-card flex flex-row items-center gap-3.5 px-4 py-2.5 transition-colors max-md:min-h-[73px] sm:px-8 md:flex-col md:items-stretch md:gap-0 md:overflow-hidden md:rounded-md md:border md:p-0 md:transition-colors md:duration-[180ms] md:ease-[var(--ease-hover-lift)]"
		>
			<div
				data-recipe-slot=""
				data-recipe-image-transition={
					isTransitioning && imageObjectKey ? '' : undefined
				}
				// Without a photo, a plain surface the size of one, so the names in
				// a row line up. It holds nothing to read.
				aria-hidden={imageObjectKey ? undefined : true}
				className={cn(
					'relative size-[52px] shrink-0 overflow-hidden rounded-md max-md:order-last md:aspect-[4/3] md:h-auto md:w-full md:rounded-none',
					// No slot on a phone: the row ends with its text.
					!imageObjectKey && 'md:bg-muted max-md:hidden',
				)}
			>
				{imageObjectKey ? (
					<Img
						src={`/resources/images?objectKey=${encodeURIComponent(imageObjectKey)}`}
						// Decorative: the card's link already reads the title.
						alt=""
						className="h-full w-full object-cover transition-transform group-hover:scale-[1.02]"
						{...IMG_SIZES.card}
					/>
				) : null}
			</div>

			<div className="flex min-w-0 flex-1 flex-col justify-center md:justify-start md:p-5">
				<div className="flex items-center gap-1.5">
					<h3
						className={cn(
							'text-list-name min-w-0 font-medium',
							iconsClipped && 'max-md:flex',
						)}
					>
						<span ref={nameRef} className="line-clamp-3 md:line-clamp-2">
							{/* Its own element, so the name reads as itself apart from the
							    status icons' words. */}
							<span>{title}</span>
							{/* On a phone only the heart follows the name; To try sits
							    in the metadata row below. On desktop both sit in the
							    footer metadata row beside cook time. */}
							{isFavorite && (
								<>
									<Icon
										name="heart-filled"
										data-favorite=""
										aria-hidden="true"
										className="text-primary ml-2 inline-block size-3.5 align-baseline md:hidden"
									/>
									<span className="sr-only md:hidden"> Favorite</span>
								</>
							)}
						</span>
						{iconsClipped ? (
							<span className="mb-1.5 ml-1 inline-flex shrink-0 items-center gap-1 self-end md:hidden">
								<Icon
									name="heart-filled"
									data-favorite="end"
									className="text-primary size-3.5 shrink-0"
								/>
							</span>
						) : null}
					</h3>
				</div>

				{hasPhoneMeta ? (
					<p
						data-recipe-meta=""
						className="text-muted-foreground mt-[3px] flex min-w-0 items-center gap-2 text-sm leading-snug md:hidden"
					>
						{toTry || phoneTime ? (
							<span className={cn('shrink-0', !toTry && 'font-semibold')}>
								{toTry ? (
									<>
										<span data-to-try="" className="font-normal">
											To try
										</span>
										{phoneTime ? <span aria-hidden="true"> · </span> : null}
									</>
								) : null}
								{phoneTime ? (
									<span className={cn(toTry && 'font-semibold')}>
										{phoneTime}
									</span>
								) : null}
							</span>
						) : null}
						{description ? (
							<span className="min-w-0 truncate">{description}</span>
						) : null}
					</p>
				) : null}

				{description && (
					<p className="text-muted-foreground hidden md:mt-1 md:line-clamp-2 md:text-sm">
						{description}
					</p>
				)}

				{hasDesktopFooter ? (
					<div className="text-muted-foreground text-label mt-auto hidden flex-wrap items-center gap-x-1.5 pt-2 md:flex">
						{phoneTime ? (
							<span className="tabular-nums">{phoneTime}</span>
						) : null}
						{phoneTime && (toTry || isFavorite) ? (
							<span aria-hidden="true">·</span>
						) : null}
						{toTry ? (
							<span data-to-try-desktop="" className="font-normal">
								To try
							</span>
						) : null}
						{toTry && isFavorite ? <span aria-hidden="true">·</span> : null}
						{isFavorite ? (
							<span
								data-favorite-desktop=""
								className="text-primary inline-flex items-center gap-1"
							>
								<Icon
									name="heart-filled"
									aria-hidden="true"
									className="size-3.5 shrink-0"
								/>
								<span className="sr-only">Favorite</span>
							</span>
						) : null}
					</div>
				) : null}
			</div>
		</PushLink>
	)
}

/**
 * Whether `ref`'s line clamp cuts off its text. The heart inside it stays in
 * place either way, so showing a second heart outside never changes the
 * answer.
 */
function useClipped(ref: RefObject<HTMLElement | null>, enabled: boolean) {
	const [clipped, setClipped] = useState(false)
	useEffect(() => {
		const element = ref.current
		if (!enabled || !element) return
		const check = () =>
			setClipped(element.scrollHeight > element.clientHeight + 1)
		const observer = new ResizeObserver(check)
		observer.observe(element)
		check()
		return () => observer.disconnect()
	}, [ref, enabled])
	return enabled && clipped
}

export function RecipeCardGrid({
	children,
	className,
}: {
	children: React.ReactNode
	className?: string
}) {
	return (
		<div
			className={cn(
				'max-md:divide-border/40 grid grid-cols-1 max-md:-mx-4 max-md:gap-0 max-md:divide-y sm:max-md:-mx-8 md:grid-cols-2 md:gap-4 lg:grid-cols-3',
				className,
			)}
		>
			{children}
		</div>
	)
}
