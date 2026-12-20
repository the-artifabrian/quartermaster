import { useSpinDelay } from 'spin-delay'
import { cn } from '#app/utils/misc.tsx'
import { Button, type ButtonVariant } from './button.tsx'
import { Icon } from './icon.tsx'
import { Tooltip, TooltipContent, TooltipTrigger } from './tooltip.tsx'

export const StatusButton = ({
	message,
	status,
	pendingLabel,
	className,
	children,
	disabled,
	spinDelay,
	...props
}: React.ComponentProps<'button'> &
	ButtonVariant & {
		status: 'pending' | 'success' | 'error' | 'idle'
		message?: string | null
		pendingLabel?: string
		spinDelay?: Parameters<typeof useSpinDelay>[1]
	}) => {
	const delayedPending = useSpinDelay(status === 'pending', {
		delay: 400,
		minDuration: 300,
		...spinDelay,
	})
	const companion = {
		pending: delayedPending ? (
			<span
				role="status"
				className="inline-flex size-6 items-center justify-center"
			>
				<Icon name="update" className="size-3.5 animate-spin" title="loading" />
			</span>
		) : null,
		success: (
			<span
				role="status"
				className="inline-flex size-6 items-center justify-center"
			>
				<Icon name="check" className="size-3.5" title="success" />
			</span>
		),
		error: (
			<span
				role="status"
				className="bg-destructive inline-flex size-6 items-center justify-center rounded-full"
			>
				<Icon
					name="cross-1"
					className="text-destructive-foreground size-3.5"
					title="error"
				/>
			</span>
		),
		idle: null,
	}[status]

	const button =
		pendingLabel !== undefined ? (
			<Button
				className={cn('relative', className)}
				disabled={status === 'pending' || disabled}
				aria-busy={status === 'pending' || undefined}
				{...props}
			>
				<span
					className={cn(
						'inline-flex items-center justify-center gap-2',
						delayedPending && 'opacity-0',
					)}
				>
					{children}
				</span>
				{delayedPending ? (
					<span
						role="status"
						className="pointer-events-none absolute inset-0 inline-flex items-center justify-center"
					>
						<Icon name="update" className="size-3.5 animate-spin" aria-hidden />
						<span className="sr-only">{pendingLabel}</span>
					</span>
				) : null}
			</Button>
		) : (
			<Button
				className={cn('flex justify-center gap-4', className)}
				disabled={disabled}
				{...props}
			>
				<span>{children}</span>
				{companion}
			</Button>
		)

	if (message) {
		return (
			<Tooltip>
				<TooltipTrigger asChild>{button}</TooltipTrigger>
				<TooltipContent>{message}</TooltipContent>
			</Tooltip>
		)
	}

	return button
}
StatusButton.displayName = 'Button'
