import { useCallback, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { useIsDemo } from '#app/components/demo.tsx'
import { Icon, type IconName } from '#app/components/ui/icon.tsx'
import { cn } from '#app/utils/misc.tsx'
import { useUser } from '#app/utils/user.ts'

const listeners = new Set<() => void>()

function subscribeNudgeStorage(listener: () => void) {
	listeners.add(listener)
	const onStorage = (event: StorageEvent) => {
		if (event.key?.startsWith('onboarding-nudge-dismissed:')) listener()
	}
	window.addEventListener('storage', onStorage)
	return () => {
		listeners.delete(listener)
		window.removeEventListener('storage', onStorage)
	}
}

/**
 * Quiet, dismissible nudge for Demo visitors on /plan inviting them to try
 * Shopping → From Plan to see shared ingredients merge and Staples get skipped.
 */
export function DemoPlanNudge({ className }: { className?: string }) {
	const isDemo = useIsDemo()
	if (!isDemo) return null
	return (
		<OnboardingNudge
			nudgeId="demo-from-plan"
			icon="cart"
			title="Try From Plan"
			description="Open Shopping → From Plan to see shared ingredients merge and Staples get skipped."
			ctaText="Go to Shopping"
			ctaHref="/shopping"
			className={className}
		/>
	)
}

export function OnboardingNudge({
	nudgeId,
	icon,
	title,
	description,
	ctaText,
	ctaHref,
	className,
}: {
	nudgeId: string
	icon: IconName
	title: string
	description: string
	ctaText?: string
	ctaHref?: string
	className?: string
}) {
	const user = useUser()
	const storageKey = `onboarding-nudge-dismissed:${nudgeId}:${user.id}`
	const getSnapshot = useCallback(() => {
		try {
			return localStorage.getItem(storageKey) !== 'true'
		} catch {
			return true
		}
	}, [storageKey])
	const visible = useSyncExternalStore(
		subscribeNudgeStorage,
		getSnapshot,
		() => false,
	)

	if (!visible) return null

	function handleDismiss() {
		try {
			localStorage.setItem(storageKey, 'true')
		} catch {
			// Ignore storage quota/privacy-mode errors.
		}
		for (const listener of listeners) listener()
	}

	return (
		<div className={cn('flex items-start gap-2 print:hidden', className)}>
			<Icon name={icon} size="sm" className="text-primary mt-0.5 shrink-0" />
			<p className="text-muted-foreground min-w-0 flex-1 text-sm">
				<span className="text-foreground font-medium">{title}.</span>{' '}
				{description}
				{ctaText && ctaHref ? (
					<>
						{' '}
						<Link
							to={ctaHref}
							// Vertical padding widens the tap area without inflating line height.
							className="text-primary hover:text-primary/80 -my-3 inline-flex items-center gap-0.5 py-3 font-medium whitespace-nowrap"
						>
							{ctaText}
							<Icon name="chevron-right" className="size-3.5 shrink-0" />
						</Link>
					</>
				) : null}
			</p>
			<button
				type="button"
				onClick={handleDismiss}
				aria-label={`Dismiss ${title}`}
				className="text-muted-foreground hover:text-foreground -my-3 -mr-2 flex min-h-11 shrink-0 items-center px-2 text-sm font-medium"
			>
				Dismiss
			</button>
		</div>
	)
}
