import { useCallback, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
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
	const getSnapshot = useCallback(
		() => localStorage.getItem(storageKey) !== 'true',
		[storageKey],
	)
	const visible = useSyncExternalStore(
		subscribeNudgeStorage,
		getSnapshot,
		() => true,
	)

	if (!visible) return null

	function handleDismiss() {
		localStorage.setItem(storageKey, 'true')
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
							// Inline padding widens the tap area without moving the text.
							className="text-primary hover:text-primary/80 inline-flex items-center gap-0.5 py-3 font-medium whitespace-nowrap"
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
				className="text-muted-foreground hover:text-foreground -my-3 -mr-2 flex min-h-11 shrink-0 items-center px-2 text-sm font-medium"
			>
				Dismiss
			</button>
		</div>
	)
}
