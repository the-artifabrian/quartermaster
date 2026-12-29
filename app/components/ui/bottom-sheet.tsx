import {
	type CSSProperties,
	type ReactNode,
	type RefObject,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from 'react'
import { createPortal } from 'react-dom'
import { closeUndoForSheet } from '#app/components/undo-delete.tsx'
import {
	KEYBOARD_INSET_THRESHOLD_PX,
	useSheetDrag,
} from '#app/hooks/use-sheet-drag.ts'
import { cn } from '#app/utils/misc.tsx'
import { Icon } from './icon.tsx'

const FOCUSABLE_SELECTOR =
	'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'

/** A sheet that leaves without an animation still unmounts after this. */
const EXIT_FALLBACK_MS = 500

/**
 * A phone: below `sm`, or on its side (a finger on a short screen). There a
 * sheet sits on the bottom edge and can be pulled down; elsewhere it is a
 * centered dialog. The `dialog:` variant in tailwind.css is the opposite.
 */
const SHEET_QUERY = '(width < 40rem), (pointer: coarse) and (height <= 500px)'

/**
 * Whether a picker or form opening now should be a bottom sheet: on a phone
 * (SHEET_QUERY). Wider screens keep their popover or inline panel. Read when
 * it opens, so the server and the first render agree; no `matchMedia` (jsdom)
 * means the wide UI.
 */
export function opensAsSheet() {
	if (typeof window === 'undefined' || !window.matchMedia) return false
	return window.matchMedia(SHEET_QUERY).matches
}

export { KEYBOARD_INSET_THRESHOLD_PX }

export type SheetViewportMetrics = {
	keyboardInset: number
	visibleHeight: number
}

/**
 * Computes how far the software keyboard pushes up a phone bottom sheet and
 * the visible viewport height it should fit inside. Small deltas (<= 150px) are
 * ignored to avoid Safari address-bar / toolbar jitter, and pinch-zoomed
 * viewports (`scale !== 1`) are ignored so zooming never lifts the sheet.
 */
export function computeSheetKeyboardInset(
	innerHeight: number,
	viewport:
		{ height: number; offsetTop: number; scale?: number } | null | undefined,
): SheetViewportMetrics {
	const safeInner =
		Number.isFinite(innerHeight) && innerHeight > 0
			? Math.round(innerHeight)
			: 0
	if (
		safeInner === 0 ||
		!viewport ||
		!Number.isFinite(viewport.height) ||
		viewport.height <= 0 ||
		!Number.isFinite(viewport.offsetTop)
	) {
		return { keyboardInset: 0, visibleHeight: safeInner }
	}
	const scale = viewport.scale ?? 1
	if (!Number.isFinite(scale) || Math.abs(scale - 1) > 0.01) {
		return { keyboardInset: 0, visibleHeight: safeInner }
	}
	const safeOffsetTop = Math.max(0, viewport.offsetTop)
	const rawInset = Math.round(safeInner - (viewport.height + safeOffsetTop))
	const keyboardOpen = safeInner - viewport.height > KEYBOARD_INSET_THRESHOLD_PX
	return {
		keyboardInset: keyboardOpen ? Math.max(0, rawInset) : 0,
		visibleHeight: Math.max(0, Math.round(viewport.height)),
	}
}

/** The sheet that is open now. Opening another closes it first. */
let openSheet: { close: () => void } | null = null

/**
 * Closes the sheet `root` belongs to at once, for a push that starts from
 * inside it (PushLink): iOS dismisses a sheet as the push begins. Hidden
 * (tailwind.css), it is not in the leaving page's picture, and when its owner
 * goes with that page no copy plays its exit over the new one.
 */
export function dismissSheetForPush(element: HTMLElement) {
	const root = element.closest<HTMLElement>('[data-bottom-sheet]')
	if (!root) return
	root.setAttribute('data-push-dismissed', '')
	openSheet?.close()
}

type BottomSheetProps = {
	open: boolean
	/** Backdrop tap, Escape, the close button and a pull down all call this. */
	onClose: () => void
	/** The id the title gets; the dialog is labelled by it. */
	labelledBy: string
	/** The serif title at the top left, beside the round Close button. */
	title: ReactNode
	/** One line under the title. */
	description?: ReactNode
	/**
	 * Takes focus when the sheet opens. Without it focus goes to whatever a
	 * child focused, else the first thing that can take it (Close).
	 */
	initialFocusRef?: RefObject<HTMLElement | null>
	/**
	 * Takes focus back once the sheet is gone, for a sheet opened from a menu
	 * item that is gone by then. Without it focus goes back to what had it.
	 */
	returnFocusRef?: RefObject<HTMLElement | null>
	/** Classes for the panel. */
	className?: string
	/** Classes for the part under the header, which scrolls. */
	bodyClassName?: string
	/** Optional non-scrolling bar pinned to the bottom of the panel. */
	footer?: ReactNode
	/** When false, blocks backdrop, Escape, Close, and pull-down dismiss. */
	dismissible?: boolean
	children?: ReactNode
}

/**
 * The phone's bottom sheet, one anatomy for every sheet: a grabber, a serif
 * title with an optional line under it, and a round Close button. It covers
 * the tab bar over a dimmed page; off a phone (SHEET_QUERY) it is a centered
 * dialog. The panel slides up from below on open and leaves the same way on
 * close while the backdrop fades (tailwind.css, "Bottom sheets"). It stays
 * mounted until its exit has run, then unmounts and gives focus back to
 * whatever had it before the sheet opened, unless focus has moved on since.
 *
 * It renders on `<body>`, so nothing around its owner (a hidden layout, a
 * row's `inert` or transform, a form) reaches it. If its owner goes away
 * while it is open (a row deleted elsewhere, a Meal moved to another day), a
 * copy of it still plays the exit.
 *
 * While open it is modal to the keyboard: Escape closes it and Tab cycles
 * within it. On a phone it can also be pulled down to close (useSheetDrag).
 */
export function BottomSheet({ open, ...props }: BottomSheetProps) {
	const [rendered, setRendered] = useState(open)
	if (open && !rendered) setRendered(true)
	if (!rendered) return null
	return (
		<SheetFrame {...props} open={open} onExited={() => setRendered(false)} />
	)
}

function SheetFrame({
	open,
	onClose,
	onExited,
	labelledBy,
	title,
	description,
	initialFocusRef,
	returnFocusRef,
	className,
	bodyClassName,
	footer,
	dismissible = true,
	children,
}: BottomSheetProps & { onExited: () => void }) {
	const rootRef = useRef<HTMLDivElement>(null)
	const panelRef = useRef<HTMLDivElement>(null)
	const backdropRef = useRef<HTMLDivElement>(null)
	const [viewportMetrics, setViewportMetrics] =
		useState<SheetViewportMetrics | null>(null)
	// Read while the trigger still has focus, before this sheet takes it.
	const previouslyFocusedRef = useRef<HTMLElement | null>(
		typeof document !== 'undefined'
			? (document.activeElement as HTMLElement | null)
			: null,
	)
	const onCloseRef = useRef(onClose)
	const onExitedRef = useRef(onExited)
	const dismissibleRef = useRef(dismissible)
	useEffect(() => {
		onCloseRef.current = onClose
		onExitedRef.current = onExited
		dismissibleRef.current = dismissible
	})
	const [self] = useState(() => ({ close: () => onCloseRef.current() }))
	const requestClose = () => {
		if (!dismissibleRef.current) return false
		onCloseRef.current()
		return true
	}

	useSheetDrag({
		open,
		// A centered dialog has no edge to pull it toward.
		enabled: () =>
			dismissibleRef.current && window.matchMedia(SHEET_QUERY).matches,
		panelRef,
		backdropRef,
		onDismiss: requestClose,
	})

	// Track visualViewport while a phone sheet is open so it lifts above the
	// software keyboard and shrinks max-height to stay under --safe-top.
	useEffect(() => {
		if (!open) return
		const vv = window.visualViewport
		if (!vv || !window.matchMedia) return
		const read = () => {
			if (!window.matchMedia(SHEET_QUERY).matches) {
				setViewportMetrics(null)
				return
			}
			const next = computeSheetKeyboardInset(window.innerHeight, vv)
			setViewportMetrics((prev) =>
				prev &&
				prev.keyboardInset === next.keyboardInset &&
				prev.visibleHeight === next.visibleHeight
					? prev
					: next,
			)
		}
		read()
		vv.addEventListener('resize', read)
		vv.addEventListener('scroll', read)
		window.addEventListener('resize', read)
		return () => {
			vv.removeEventListener('resize', read)
			vv.removeEventListener('scroll', read)
			window.removeEventListener('resize', read)
		}
	}, [open])

	// A push from inside the sheet hid it as it left (dismissSheetForPush). A
	// reopen during that exit keeps this frame: it shows again, before it
	// paints, and turns back up from where the exit had got to.
	useLayoutEffect(() => {
		if (open) rootRef.current?.removeAttribute('data-push-dismissed')
	}, [open])

	// Take focus on each open unless a child claimed it. A reopen during the
	// exit keeps this instance, so it takes focus again and remembers where
	// focus was then.
	const mountedRef = useRef(false)
	useEffect(() => {
		if (!open) return
		const panel = panelRef.current
		if (!panel) return
		const active = document.activeElement as HTMLElement | null
		if (
			mountedRef.current &&
			active &&
			active !== document.body &&
			!panel.contains(active)
		) {
			previouslyFocusedRef.current = active
		}
		mountedRef.current = true
		// The panel is still below the screen as it starts to slide up.
		const initial = initialFocusRef?.current
		if (initial && panel.contains(initial)) {
			initial.focus({ preventScroll: true })
		} else if (!panel.contains(active)) {
			panel
				.querySelector<HTMLElement>(FOCUSABLE_SELECTOR)
				?.focus({ preventScroll: true })
		}
	}, [open, initialFocusRef])

	// Give focus back once the sheet is gone, unless another sheet has opened
	// since (focus belongs in that one) or focus has moved on during the exit,
	// such as to another row's menu. The sheet is off the page by now, so focus
	// that was in it is on the body.
	const returnFocusRefRef = useRef(returnFocusRef)
	useEffect(
		() => () => {
			const active = document.activeElement
			const focusMovedOn = active != null && active !== document.body
			const previouslyFocused =
				returnFocusRefRef.current?.current ?? previouslyFocusedRef.current
			if (
				openSheet === null &&
				!focusMovedOn &&
				previouslyFocused?.isConnected
			) {
				previouslyFocused.focus({ preventScroll: true })
			}
		},
		[],
	)

	// An owner that goes away before the sheet's exit has run (while it is
	// open or already leaving) takes it along at once. A copy, inert, plays
	// the exit in its place.
	const exitedRef = useRef(false)
	useLayoutEffect(() => {
		const root = rootRef.current
		return () => {
			if (exitedRef.current || !root?.isConnected) return
			if (root.hasAttribute('data-push-dismissed')) return
			playExitCopy(root)
		}
	}, [])

	useEffect(() => {
		if (!open) return
		// An Undo toast would sit over the sheet's controls: it goes.
		closeUndoForSheet()
		const other = openSheet
		openSheet = self
		if (other && other !== self) other.close()
		return () => {
			if (openSheet === self) openSheet = null
		}
	}, [open, self])

	// Escape and the focus trap belong to the open sheet only, not to one
	// that is leaving.
	useEffect(() => {
		if (!open) return
		function handleKeyDown(event: KeyboardEvent) {
			if (event.key === 'Escape') {
				if (dismissibleRef.current) onCloseRef.current()
				return
			}
			if (event.key !== 'Tab') return
			const panel = panelRef.current
			if (!panel) return
			// A tap on a part of the panel that takes no focus focuses the panel;
			// Tab from there goes to its first control on its own, Shift+Tab
			// would leave it.
			if (document.activeElement === panel && event.shiftKey) {
				const focusable =
					panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
				const last = focusable[focusable.length - 1]
				if (last) {
					event.preventDefault()
					last.focus()
				}
				return
			}
			const focusable = Array.from(
				panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
			)
			const first = focusable[0]
			const last = focusable.at(-1)
			if (!first || !last) return
			if (event.shiftKey && document.activeElement === first) {
				event.preventDefault()
				last.focus()
			} else if (!event.shiftKey && document.activeElement === last) {
				event.preventDefault()
				first.focus()
			}
		}
		document.addEventListener('keydown', handleKeyDown)
		return () => document.removeEventListener('keydown', handleKeyDown)
	}, [open])

	// Unmount once the exit transitions have run. Reopening cancels them, and
	// the sheet stays.
	useEffect(() => {
		if (open) {
			exitedRef.current = false
			return
		}
		let done = false
		const finish = () => {
			if (done) return
			done = true
			exitedRef.current = true
			onExitedRef.current()
		}
		// getAnimations flushes style, so it sees the transitions the closed
		// state has just started.
		// An endless animation inside (a spinner, a pulsing mic) never finishes.
		const animations = (
			rootRef.current?.getAnimations?.({ subtree: true }) ?? []
		).filter(
			(animation) => animation.effect?.getTiming().iterations !== Infinity,
		)
		const fallback = window.setTimeout(finish, EXIT_FALLBACK_MS)
		void Promise.allSettled(animations.map((a) => a.finished)).then(finish)
		return () => {
			done = true
			window.clearTimeout(fallback)
		}
	}, [open])

	const state = open ? 'open' : 'closed'
	const descriptionId = `${labelledBy}-description`
	const keyboardInset = viewportMetrics?.keyboardInset ?? 0
	const panelStyle =
		viewportMetrics != null
			? ({
					'--sheet-kb-inset':
						keyboardInset > 0 ? `${keyboardInset}px` : undefined,
					'--sheet-viewport-h': `${viewportMetrics.visibleHeight}px`,
				} as CSSProperties)
			: undefined
	const hasBody = children != null && children !== false

	const frame = (
		<div
			ref={rootRef}
			data-bottom-sheet=""
			data-state={state}
			className="dialog:items-center dialog:p-4 fixed inset-0 z-60 flex items-end justify-center"
		>
			<div
				ref={backdropRef}
				data-bottom-sheet-backdrop=""
				data-state={state}
				className="absolute inset-0 bg-black/40"
				onClick={() => {
					if (dismissibleRef.current) onCloseRef.current()
				}}
			/>
			<div
				ref={panelRef}
				role="dialog"
				aria-modal="true"
				// Taps on its text keep focus in the sheet, not on the page.
				tabIndex={-1}
				aria-labelledby={labelledBy}
				aria-describedby={description != null ? descriptionId : undefined}
				data-bottom-sheet-panel=""
				data-state={state}
				style={panelStyle}
				className={cn(
					// Never taller than the visible viewport under the status bar.
					'bg-card shadow-warm-lg dialog:max-h-[85dvh] dialog:rounded-[24px] dialog:border border-border/60 relative flex max-h-[calc(var(--sheet-viewport-h,100dvh)-var(--safe-top)-1rem)] w-full max-w-md flex-col rounded-t-[28px] border-t outline-none dark:border-white/12',
					className,
				)}
			>
				{/* The handle a pull down closes the sheet by. A pull anywhere
				    on the sheet does the same, so it is only a cue. */}
				<div
					aria-hidden
					data-bottom-sheet-grabber=""
					className="bg-muted-foreground/30 dialog:hidden mx-auto mt-2 h-[5px] w-9 shrink-0 rounded-full"
				/>
				<div className="dialog:pt-4 flex shrink-0 items-start gap-3 px-5 pt-2 pb-3">
					{/* pt-2 sets the title's first line level with the 44px Close. */}
					<div className="min-w-0 flex-1 pt-2">
						<h2 id={labelledBy} className="font-serif text-xl leading-7">
							{title}
						</h2>
						{description != null && (
							<p
								id={descriptionId}
								className="text-muted-foreground mt-0.5 text-sm"
							>
								{description}
							</p>
						)}
					</div>
					<BottomSheetClose
						disabled={!dismissible}
						onClose={() => {
							if (dismissibleRef.current) onCloseRef.current()
						}}
					/>
				</div>
				{hasBody && (
					<div
						data-bottom-sheet-body=""
						className={cn(
							// Clears the home indicator on a phone when there is no footer.
							'min-h-0 flex-1 overflow-y-auto overscroll-contain px-5',
							footer != null
								? 'pb-3'
								: keyboardInset > 0
									? 'dialog:pb-5 pb-5'
									: 'dialog:pb-5 pb-[calc(1.25rem+var(--safe-bottom))]',
							bodyClassName,
						)}
					>
						{children}
					</div>
				)}
				{footer != null && (
					<div
						data-bottom-sheet-footer=""
						className={cn(
							'border-border/50 dialog:pb-4 min-h-0 shrink overflow-y-auto border-t px-5 pt-3',
							hasBody && 'max-h-[60%]',
							keyboardInset > 0 ? 'pb-4' : 'pb-[calc(1rem+var(--safe-bottom))]',
						)}
					>
						{footer}
					</div>
				)}
			</div>
		</div>
	)
	// A sheet opens on a tap, after hydration; the server never renders one.
	return typeof document === 'undefined'
		? frame
		: createPortal(frame, document.body)
}

/**
 * Plays a sheet's exit on an inert copy of it, for a sheet whose owner went
 * away while it was open. The copy starts where the sheet was, so its entry
 * (`@starting-style`) must not run first.
 */
function playExitCopy(root: HTMLElement) {
	const copy = root.cloneNode(true) as HTMLElement
	copy.inert = true
	copy.setAttribute('aria-hidden', 'true')
	for (const element of copy.querySelectorAll('[id]'))
		element.removeAttribute('id')
	const originals = [
		root,
		...root.querySelectorAll<HTMLElement>('[data-state]'),
	]
	const parts = [copy, ...copy.querySelectorAll<HTMLElement>('[data-state]')]
	// From where the sheet is now: open, pulled part way, or already leaving.
	parts.forEach((part, index) => {
		const shown = getComputedStyle(originals[index]!)
		part.style.transition = 'none'
		part.style.setProperty('transform', shown.transform, 'important')
		part.style.setProperty('opacity', shown.opacity, 'important')
		part.setAttribute('data-state', 'open')
	})
	document.body.append(copy)
	// A copy has none of the scrolled positions.
	const body = root.querySelector('[data-bottom-sheet-body]')
	const copyBody = copy.querySelector('[data-bottom-sheet-body]')
	if (body && copyBody) copyBody.scrollTop = body.scrollTop
	copy.getBoundingClientRect()
	for (const part of parts) {
		part.style.removeProperty('transition')
		part.style.removeProperty('transform')
		part.style.removeProperty('opacity')
		part.setAttribute('data-state', 'closed')
	}
	// Gone once its exit has run; at once where nothing animates (jsdom).
	const exits = copy.getAnimations?.({ subtree: true }) ?? []
	if (exits.length === 0) {
		copy.remove()
		return
	}
	const fallback = window.setTimeout(() => copy.remove(), EXIT_FALLBACK_MS)
	void Promise.allSettled(exits.map((exit) => exit.finished)).then(() => {
		window.clearTimeout(fallback)
		copy.remove()
	})
}

function BottomSheetClose({
	onClose,
	disabled = false,
}: {
	onClose: () => void
	disabled?: boolean
}) {
	return (
		<button
			type="button"
			disabled={disabled}
			onClick={onClose}
			// A 44pt target around a smaller round button.
			className="group/close -mr-2 flex size-11 shrink-0 items-center justify-center rounded-full disabled:opacity-50"
			aria-label="Close"
		>
			<span className="bg-muted text-muted-foreground group-hover/close:text-foreground flex size-8 items-center justify-center rounded-full transition-colors group-active/close:scale-95">
				<Icon name="cross-1" className="size-3.5" />
			</span>
		</button>
	)
}
