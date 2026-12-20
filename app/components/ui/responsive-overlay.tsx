import {
	cloneElement,
	type ComponentProps,
	type ReactElement,
	type ReactNode,
	type RefObject,
	useState,
} from 'react'
import { BottomSheet, opensAsSheet } from './bottom-sheet.tsx'
import {
	Popover,
	PopoverAnchor,
	PopoverContent,
	PopoverTrigger,
} from './popover.tsx'

type PopoverContentProps = ComponentProps<typeof PopoverContent>

export type ResponsiveOverlayContext = {
	inSheet: boolean
	close: () => void
}

export type ResponsiveOverlayProps = {
	open?: boolean
	onOpenChange?: (open: boolean) => void
	/** Single trigger element shared between Popover and BottomSheet. */
	trigger?: ReactElement
	/** Anchor element for externally controlled Popover mode (no trigger toggle). */
	anchor?: ReactNode
	anchorClassName?: string
	/** Always open in a BottomSheet regardless of viewport size. */
	alwaysSheet?: boolean
	/** Wide-viewport container: `'popover'` (default) or `'inline'` (no Popover). */
	widePresentation?: 'popover' | 'inline'
	// BottomSheet props
	labelledBy: string
	title: ReactNode
	description?: ReactNode
	initialFocusRef?: RefObject<HTMLElement | null>
	returnFocusRef?: RefObject<HTMLElement | null>
	sheetClassName?: string
	bodyClassName?: string
	// PopoverContent props
	align?: PopoverContentProps['align']
	side?: PopoverContentProps['side']
	sideOffset?: PopoverContentProps['sideOffset']
	collisionPadding?: PopoverContentProps['collisionPadding']
	popoverClassName?: string
	popoverAriaLabelledBy?: string
	onOpenAutoFocus?: PopoverContentProps['onOpenAutoFocus']
	onCloseAutoFocus?: PopoverContentProps['onCloseAutoFocus']
	children: ReactNode | ((ctx: ResponsiveOverlayContext) => ReactNode)
}

/**
 * Renders a single trigger (or anchored/externally controlled overlay) that
 * opens as a `BottomSheet` on phones (including landscape coarse-pointer
 * screens via `opensAsSheet()`) or a `Popover` (or inline panel) on wider
 * screens. Presentation is decided at open time so SSR and first render agree.
 */
export function ResponsiveOverlay({
	open: openProp,
	onOpenChange,
	trigger,
	anchor,
	anchorClassName,
	alwaysSheet = false,
	widePresentation = 'popover',
	labelledBy,
	title,
	description,
	initialFocusRef,
	returnFocusRef,
	sheetClassName,
	bodyClassName,
	align,
	side,
	sideOffset,
	collisionPadding,
	popoverClassName,
	popoverAriaLabelledBy,
	onOpenAutoFocus,
	onCloseAutoFocus,
	children,
}: ResponsiveOverlayProps) {
	const [openState, setOpenState] = useState(false)
	const open = openProp ?? openState
	const [prevOpen, setPrevOpen] = useState(false)
	const [inSheet, setInSheet] = useState(alwaysSheet)

	// Decide sheet vs popover synchronously on every false -> true open (both
	// trigger-driven and externally controlled). Never reads matchMedia while
	// closed so SSR and hydration agree.
	if (open !== prevOpen) {
		setPrevOpen(open)
		if (open) {
			setInSheet(alwaysSheet || opensAsSheet())
		}
	}

	function handleOpenChange(nextOpen: boolean) {
		if (nextOpen) {
			setInSheet(alwaysSheet || opensAsSheet())
		}
		if (openProp === undefined) {
			setOpenState(nextOpen)
		}
		onOpenChange?.(nextOpen)
	}

	const close = () => handleOpenChange(false)
	const renderContent = (sheet: boolean) =>
		typeof children === 'function'
			? children({ inSheet: sheet, close })
			: children

	const sheet = inSheet ? (
		<BottomSheet
			open={open}
			onClose={close}
			labelledBy={labelledBy}
			title={title}
			description={description}
			initialFocusRef={initialFocusRef}
			returnFocusRef={returnFocusRef}
			className={sheetClassName}
			bodyClassName={bodyClassName}
		>
			{renderContent(true)}
		</BottomSheet>
	) : null

	if (widePresentation === 'inline') {
		return (
			<>
				{!(open && !inSheet) ? trigger : null}
				{open && !inSheet ? (
					<div data-inline-overlay="">{renderContent(false)}</div>
				) : null}
				{sheet}
			</>
		)
	}

	const triggerEl = trigger
		? cloneElement(trigger as ReactElement<Record<string, unknown>>, {
				'aria-expanded': open,
			})
		: null

	const hasPopoverTarget = Boolean(anchor || triggerEl)

	return (
		<>
			{hasPopoverTarget ? (
				<Popover open={open && !inSheet} onOpenChange={handleOpenChange}>
					{anchor ? (
						<PopoverAnchor className={anchorClassName}>{anchor}</PopoverAnchor>
					) : (
						<PopoverTrigger asChild>{triggerEl}</PopoverTrigger>
					)}
					<PopoverContent
						align={align}
						side={side}
						sideOffset={sideOffset}
						collisionPadding={collisionPadding}
						aria-labelledby={popoverAriaLabelledBy}
						aria-label={
							!popoverAriaLabelledBy && typeof title === 'string'
								? title
								: undefined
						}
						className={popoverClassName}
						onOpenAutoFocus={onOpenAutoFocus}
						onCloseAutoFocus={onCloseAutoFocus}
					>
						{renderContent(false)}
					</PopoverContent>
				</Popover>
			) : null}
			{sheet}
		</>
	)
}
