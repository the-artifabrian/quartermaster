import { cn } from '#app/utils/misc.tsx'
import { useIsNativeShell } from '#app/utils/request-info.ts'
import { useUser } from '#app/utils/user.ts'
import { PushLink } from './push-link.tsx'

export function UserDropdown({ className }: { className?: string }) {
	const user = useUser()
	const isNativeShell = useIsNativeShell()
	const initial = (user.name ?? user.username).charAt(0).toUpperCase()
	return (
		<PushLink
			to="/settings/profile"
			prefetch="intent"
			// In the iOS app the initial stands alone, without the ring, in a 44pt
			// hit area.
			className={cn(
				className,
				'text-foreground/80 hover:text-foreground flex items-center gap-2 rounded-full transition-colors',
				isNativeShell ? 'p-1.5' : 'px-1.5 py-1',
			)}
			aria-label="Settings"
		>
			<span
				className="flex size-7 items-center justify-center rounded-full border-[1.5px] border-current text-[0.6875rem] leading-none font-semibold"
				aria-hidden="true"
			>
				{initial}
			</span>
			<span className="hidden text-sm font-medium sm:inline">
				{user.name ?? user.username}
			</span>
		</PushLink>
	)
}
