import { useEffect } from 'react'
import { Link, useLocation } from 'react-router'
import { cn } from '#app/utils/misc.tsx'
import { SegmentedLinks } from './ui/segmented-control.tsx'
import { TabTitle } from './ui/title-add-button.tsx'

type ShoppingView = 'shopping' | 'staples'

const PATHS = { shopping: '/shopping', staples: '/staples' } as const

// History entries this switch has already arrived on, so Back to one (or a
// reload, which keeps its state) does not slide the pill again.
const seenEntries = new Set<string>()
// False until a switch has mounted in this document. The first one may be the
// hydration render, which has to match the server's (no slide), and a
// switch's state only means "just switched" once one has been on screen.
let switchMounted = false

/**
 * List-local switch between Shopping and Staples. Both live in the global
 * Shopping destination, so this is a pair of route links, not a tab system.
 * Wider screens show it under the title; a phone uses ShoppingTitle.
 */
export function ShoppingSwitch({
	active,
	className,
}: {
	active: ShoppingView
	className?: string
}) {
	const location = useLocation()
	const state = location.state as { shoppingSwitchFrom?: ShoppingView } | null
	const from =
		switchMounted && state?.shoppingSwitchFrom && !seenEntries.has(location.key)
			? PATHS[state.shoppingSwitchFrom]
			: undefined
	useEffect(() => {
		switchMounted = true
		if (state?.shoppingSwitchFrom) seenEntries.add(location.key)
		// Only the arrival counts; later renders of this entry don't slide.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [])
	return (
		<SegmentedLinks
			aria-label="Shopping"
			links={[
				{
					to: PATHS.shopping,
					label: 'Shopping',
					viewTransition: true,
					state: { shoppingSwitchFrom: active },
				},
				{
					to: PATHS.staples,
					label: 'Staples',
					viewTransition: true,
					state: { shoppingSwitchFrom: active },
				},
			]}
			current={PATHS[active]}
			slideFrom={from}
			className={cn('mb-3 w-fit', className)}
		/>
	)
}

const LABELS = { shopping: 'Shopping', staples: 'Staples' } as const

/**
 * A phone's title on both screens: "Shopping" and "Staples" side by side at
 * the tab title's size, two links. The screen showing is the page's heading,
 * in ink; the other is in the faint colour, which large text may take. Its
 * hover and press darken the text, so it never fades below 3:1 or sits on a
 * fill.
 *
 * Below 390px the two titles (and the Add Staple + or search magnifier) get
 * tight at 40px, so they step down to 34px there.
 */
export function ShoppingTitle({
	active,
	className,
}: {
	active: ShoppingView
	className?: string
}) {
	return (
		<nav
			aria-label="Shopping"
			className={cn('flex min-w-0 items-center gap-4', className)}
		>
			{(['shopping', 'staples'] as const).map((view) => {
				const current = view === active
				const link = (
					<Link
						to={PATHS[view]}
						// The same cross-fade as the switch.
						viewTransition
						aria-current={current ? 'page' : undefined}
						className={cn(
							'flex min-h-11 items-center',
							current
								? 'text-foreground transition-opacity active:opacity-60'
								: 'text-faint hover:text-muted-foreground active:text-muted-foreground',
						)}
					>
						{LABELS[view]}
					</Link>
				)
				return current ? (
					<TabTitle key={view} className="max-[24.375rem]:text-[2.125rem]">
						{link}
					</TabTitle>
				) : (
					<span
						key={view}
						className="font-serif text-[2.5rem] leading-[1.05] max-[24.375rem]:text-[2.125rem]"
					>
						{link}
					</span>
				)
			})}
		</nav>
	)
}
