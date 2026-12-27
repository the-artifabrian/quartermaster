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
	const shiftRef = useRef(0)

	useLayoutEffect(() => {
		if (!open) {
			shiftRef.current = 0
			setHorizontalShift(0)
			return
		}
		const update = () => {
			const el = tooltipRef.current
			if (!el) return
			const rect = el.getBoundingClientRect()
			const unshiftedLeft = rect.left - shiftRef.current
			const unshiftedRight = rect.right - shiftRef.current
			const viewportWidth = window.innerWidth
			let shift = 0
			if (unshiftedLeft < VIEWPORT_MARGIN) {
				shift = VIEWPORT_MARGIN - unshiftedLeft
			} else if (unshiftedRight > viewportWidth - VIEWPORT_MARGIN) {
				shift = viewportWidth - VIEWPORT_MARGIN - unshiftedRight
			}
			const rounded = Math.round(shift)
			shiftRef.current = rounded
			setHorizontalShift(rounded)
		}
		update()
		window.addEventListener('resize', update)
		return () => window.removeEventListener('resize', update)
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
				style={{
					translate:
						horizontalShift !== 0
							? `calc(-50% + ${horizontalShift}px) 0`
							: '-50% 0',
				}}
				className={cn(
					'bg-popover text-popover-foreground shadow-warm-md pointer-events-none absolute bottom-full left-1/2 z-50 mb-2 rounded-lg border px-3 py-1.5 text-sm font-medium whitespace-nowrap transition-opacity',
					open ? 'opacity-100' : 'opacity-0',
				)}
				aria-hidden={!open}
			>
				{converted}
			</span>
		</span>
	)
}
