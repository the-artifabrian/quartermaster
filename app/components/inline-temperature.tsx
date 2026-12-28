import { useId, useLayoutEffect, useRef, useState } from 'react'
import { cn } from '#app/utils/misc.tsx'

const VIEWPORT_MARGIN = 12

export function InlineTemperature({
	originalText,
	converted,
	unit,
	useMetric = false,
	isChecked = false,
}: {
	originalText: string
	converted: string
	unit?: 'F' | 'C'
	useMetric?: boolean
	isChecked?: boolean
}) {
	const [hoverOpen, setHoverOpen] = useState(false)
	const [inlineOpen, setInlineOpen] = useState(false)
	const [horizontalShift, setHorizontalShift] = useState(0)
	const tooltipId = useId()
	const pointerHovering = useRef(false)
	const tooltipRef = useRef<HTMLSpanElement>(null)
	const shiftRef = useRef(0)

	// When Metric is active on a Fahrenheit cue, display the converted Celsius
	// value and keep the author's exact original string as the alternate so we
	// never double-round (e.g. 325°F -> 165°C -> 330°F).
	const swapForMetric = Boolean(useMetric && unit === 'F')
	const displayText = swapForMetric ? converted : originalText
	const alternateText = swapForMetric ? originalText : converted

	useLayoutEffect(() => {
		if (!hoverOpen || isChecked) {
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
	}, [hoverOpen, isChecked])

	if (isChecked) {
		return (
			<span
				data-cooking-cue="temperature"
				className="text-faint decoration-faint/60 phone:no-underline font-medium line-through print:text-inherit print:no-underline"
			>
				{displayText}
			</span>
		)
	}

	return (
		<span className="relative inline">
			<span
				role="button"
				tabIndex={0}
				data-cooking-cue="temperature"
				aria-label={`${displayText}, converts to ${alternateText}`}
				aria-expanded={inlineOpen}
				aria-describedby={hoverOpen ? tooltipId : undefined}
				onPointerEnter={(e) => {
					if (e.pointerType !== 'touch') {
						pointerHovering.current = true
						setHoverOpen(true)
					}
				}}
				onPointerLeave={(e) => {
					if (e.pointerType !== 'touch') {
						pointerHovering.current = false
						setHoverOpen(false)
					}
				}}
				onClick={(e) => {
					e.stopPropagation()
					// Mouse hover already shows the tooltip; touch and click-only
					// interactions toggle the conversion inline in place (no touch popup).
					if (pointerHovering.current) {
						setHoverOpen(true)
						return
					}
					setInlineOpen((value) => !value)
				}}
				onKeyDown={(e) => {
					if (e.key === 'Enter' || e.key === ' ') {
						e.preventDefault()
						e.stopPropagation()
						setInlineOpen((v) => !v)
					} else if (e.key === 'Escape') {
						e.stopPropagation()
						setHoverOpen(false)
						setInlineOpen(false)
					}
				}}
				onBlur={() => {
					setHoverOpen(false)
				}}
				className="focus-visible:ring-ring text-foreground decoration-muted-foreground/60 hover:decoration-foreground cursor-pointer rounded-sm font-medium underline decoration-dotted underline-offset-4 focus-visible:ring-2 focus-visible:outline-none print:text-inherit print:no-underline"
			>
				{displayText}
			</span>
			{inlineOpen ? (
				<span
					data-testid="inline-temperature-alt"
					className="text-muted-foreground font-normal print:hidden"
				>
					{' '}
					({alternateText})
				</span>
			) : null}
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
					'bg-popover text-popover-foreground shadow-warm-md pointer-events-none absolute bottom-full left-1/2 z-50 mb-2 rounded-lg border px-3 py-1.5 text-sm font-medium whitespace-nowrap transition-opacity print:hidden [@media(hover:none)]:hidden',
					hoverOpen ? 'opacity-100' : 'opacity-0',
				)}
				aria-hidden={!hoverOpen}
			>
				{alternateText}
			</span>
		</span>
	)
}
