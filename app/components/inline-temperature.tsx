import { useId, useLayoutEffect, useRef, useState } from 'react'
import { cn } from '#app/utils/misc.tsx'

const VIEWPORT_MARGIN = 12

export function InlineTemperature({
	originalText,
	converted,
	isChecked = false,
}: {
	originalText: string
	converted: string
	isChecked?: boolean
}) {
	const [open, setOpen] = useState(false)
	const [horizontalShift, setHorizontalShift] = useState(0)
	const tooltipId = useId()
	const pointerHovering = useRef(false)
	const tooltipRef = useRef<HTMLSpanElement>(null)

	useLayoutEffect(() => {
		if (!open) {
			setHorizontalShift(0)
			return
		}
		const el = tooltipRef.current
		if (!el) return
		const rect = el.getBoundingClientRect()
		const viewportWidth = window.innerWidth
		let shift = 0
		if (rect.left < VIEWPORT_MARGIN) {
			shift = VIEWPORT_MARGIN - rect.left
		} else if (rect.right > viewportWidth - VIEWPORT_MARGIN) {
			shift = viewportWidth - VIEWPORT_MARGIN - rect.right
		}
		setHorizontalShift(Math.round(shift))
	}, [open])

	return (
		<span className="relative inline">
			<span
				role="button"
				tabIndex={0}
				data-cooking-cue="temperature"
				aria-label={`${originalText}, converts to ${converted}`}
				aria-describedby={open ? tooltipId : undefined}
				onPointerEnter={(e) => {
					if (e.pointerType !== 'touch') {
						pointerHovering.current = true
						setOpen(true)
					}
				}}
				onPointerLeave={(e) => {
					if (e.pointerType !== 'touch') {
						pointerHovering.current = false
						setOpen(false)
					}
				}}
				onClick={(e) => {
					e.stopPropagation()
					// A mouse click follows pointer-enter, which may already have opened
					// the cue. Keep it open for mouse users; touch and keyboard users can
					// toggle the cue from the same control.
					setOpen((value) => (pointerHovering.current ? true : !value))
				}}
				onKeyDown={(e) => {
					if (e.key === 'Enter' || e.key === ' ') {
						e.preventDefault()
						e.stopPropagation()
						setOpen((v) => !v)
					} else if (e.key === 'Escape') {
						e.stopPropagation()
						setOpen(false)
					}
				}}
				onBlur={() => setOpen(false)}
				className={cn(
					'focus-visible:ring-ring cursor-help rounded-sm font-medium focus-visible:ring-2 focus-visible:outline-none print:text-inherit print:no-underline',
					isChecked
						? 'text-faint decoration-faint/60 phone:no-underline line-through'
						: 'text-foreground decoration-muted-foreground/60 hover:decoration-foreground underline decoration-dotted underline-offset-4',
				)}
			>
				{originalText}
			</span>
			<span
				ref={tooltipRef}
				id={tooltipId}
				role="tooltip"
				style={
					horizontalShift !== 0
						? { transform: `translateX(calc(-50% + ${horizontalShift}px))` }
						: undefined
				}
				className={cn(
					'bg-popover text-popover-foreground shadow-warm-md pointer-events-none absolute bottom-full left-1/2 z-50 mb-2 -translate-x-1/2 rounded-lg border px-3 py-1.5 text-sm font-medium whitespace-nowrap transition-opacity',
					open ? 'opacity-100' : 'opacity-0',
				)}
				aria-hidden={!open}
			>
				{converted}
			</span>
		</span>
	)
}
