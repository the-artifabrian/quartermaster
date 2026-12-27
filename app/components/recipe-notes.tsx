import { useEffect, useId, useRef, useState } from 'react'
import { useFetcher } from 'react-router'
import { toast } from 'sonner'
import { Button } from '#app/components/ui/button.tsx'
import { Icon } from '#app/components/ui/icon.tsx'
import { Textarea } from '#app/components/ui/textarea.tsx'
import { useFetcherSettled } from '#app/hooks/use-fetcher-settled.ts'
import { cn } from '#app/utils/misc.tsx'
import { MAX_RECIPE_NOTES_LENGTH } from '#app/utils/recipe-validation.ts'

type NotesActionData = {
	success: boolean
	notes?: string | null
	error?: string
	offline?: boolean
}

const OFFLINE_NOTE_ERROR =
	'You’re offline, so your note wasn’t saved. Your text is still here.'

/**
 * Personal Recipe notes: a quiet tinted block, sans, collapsed to a few lines
 * by default so a long process note never pushes Ingredients off screen.
 * Supports inline quick-editing and adding directly on the Recipe page.
 */
export function RecipeNotes({
	notes,
	action,
	className,
}: {
	notes: string | null | undefined
	/** When supplied, enables inline quick-editing and adding notes. */
	action?: string
	className?: string
}) {
	const [expanded, setExpanded] = useState(false)
	const [overflows, setOverflows] = useState(false)
	const [editing, setEditing] = useState(false)
	const [draft, setDraft] = useState(notes ?? '')
	const [localError, setLocalError] = useState<string | null>(null)
	const textRef = useRef<HTMLParagraphElement>(null)
	const editButtonRef = useRef<HTMLButtonElement>(null)
	const textId = useId()
	const inputId = useId()
	const errorId = useId()
	const fetcher = useFetcher<NotesActionData>()
	const saving = fetcher.state !== 'idle'

	useFetcherSettled(fetcher, (data) => {
		if (data?.success) {
			const hadNotes = Boolean(notes)
			const hasNotes = Boolean(data.notes)
			setLocalError(null)
			setEditing(false)
			if (hadNotes !== hasNotes) {
				toast.success(hasNotes ? 'Note saved' : 'Note removed')
			} else {
				requestAnimationFrame(() => editButtonRef.current?.focus())
			}
		} else if (data?.error) {
			setLocalError(data.error)
		}
	})

	useEffect(() => {
		if (editing) return
		const el = textRef.current
		if (!el) return
		const measure = () => {
			if (expanded) return
			setOverflows(el.scrollHeight > el.clientHeight + 1)
		}
		measure()
		const observer = new ResizeObserver(measure)
		observer.observe(el)
		return () => observer.disconnect()
	}, [expanded, notes, editing])

	function startEditing() {
		setDraft(notes ?? '')
		setLocalError(null)
		setEditing(true)
	}

	function cancelEditing() {
		setLocalError(null)
		setDraft(notes ?? '')
		setEditing(false)
		requestAnimationFrame(() => editButtonRef.current?.focus())
	}

	function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
		if (!action) {
			event.preventDefault()
			return
		}
		if (typeof navigator !== 'undefined' && navigator.onLine === false) {
			event.preventDefault()
			setLocalError(OFFLINE_NOTE_ERROR)
			return
		}
		if (draft.length > MAX_RECIPE_NOTES_LENGTH) {
			event.preventDefault()
			setLocalError('Notes are too long')
			return
		}
		setLocalError(null)
	}

	if (editing && action) {
		const errorMessage = localError
		return (
			<div
				className={cn(
					'bg-muted/40 rounded-lg px-3.5 py-3 print:hidden',
					className,
				)}
			>
				<fetcher.Form
					method="POST"
					action={action}
					onSubmit={handleSubmit}
					onKeyDown={(event) => {
						if (event.key === 'Escape' && !saving) cancelEditing()
					}}
					className="space-y-2"
				>
					<input type="hidden" name="intent" value="updateNotes" />
					<label
						htmlFor={inputId}
						className="text-muted-foreground text-label block font-semibold"
					>
						Notes
					</label>
					<Textarea
						id={inputId}
						name="notes"
						value={draft}
						onChange={(event) => {
							setDraft(event.target.value)
							if (localError) setLocalError(null)
						}}
						placeholder="Add a note, like what you’d change next time"
						maxLength={MAX_RECIPE_NOTES_LENGTH}
						rows={3}
						autoFocus
						aria-invalid={errorMessage ? true : undefined}
						aria-describedby={errorMessage ? errorId : undefined}
						className="bg-background [field-sizing:content] resize-none text-[1.0625rem] leading-relaxed"
					/>
					{errorMessage ? (
						<p
							id={errorId}
							role="alert"
							className="text-foreground-destructive text-sm"
						>
							{errorMessage}
						</p>
					) : null}
					<div className="flex items-center justify-end gap-2">
						<Button
							type="button"
							variant="ghost"
							size="sm"
							onClick={cancelEditing}
							disabled={saving}
						>
							Cancel
						</Button>
						<Button type="submit" size="sm" disabled={saving}>
							{saving ? 'Saving…' : 'Save'}
						</Button>
					</div>
				</fetcher.Form>
			</div>
		)
	}

	if (!notes) {
		if (!action) return null
		return (
			<div className={cn('print:hidden', className)}>
				<button
					ref={editButtonRef}
					type="button"
					onClick={startEditing}
					className="text-muted-foreground hover:text-foreground focus-visible:ring-ring -ml-2 inline-flex min-h-11 items-center gap-1.5 rounded-md px-2 text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:outline-hidden"
				>
					<Icon name="plus" size="sm" />
					Add note
				</button>
			</div>
		)
	}

	return (
		<div
			className={cn(
				'bg-muted/40 rounded-lg px-3.5 py-3 print:break-inside-avoid',
				className,
			)}
		>
			<div className="mb-1 flex items-center justify-between gap-2">
				<p className="text-muted-foreground text-label font-semibold print:text-xs print:tracking-wide print:uppercase">
					Notes
				</p>
				{action ? (
					<button
						ref={editButtonRef}
						type="button"
						onClick={startEditing}
						aria-label="Edit notes"
						className="text-primary hover:text-primary/80 focus-visible:ring-ring -my-3 -mr-2.5 inline-flex min-h-11 items-center rounded-sm px-2.5 text-sm font-medium focus-visible:ring-2 focus-visible:outline-hidden print:hidden"
					>
						Edit
					</button>
				) : null}
			</div>
			<p
				ref={textRef}
				id={textId}
				className={cn(
					'text-[1.0625rem] leading-relaxed text-pretty whitespace-pre-wrap',
					!expanded && 'line-clamp-3 print:line-clamp-none',
				)}
			>
				{notes}
			</p>
			{overflows || expanded ? (
				<button
					type="button"
					aria-expanded={expanded}
					aria-controls={textId}
					onClick={() => setExpanded((value) => !value)}
					className="text-primary hover:text-primary/80 focus-visible:ring-ring mt-1 -ml-1 min-h-11 rounded-sm px-1 text-sm font-medium focus-visible:ring-2 focus-visible:outline-hidden print:hidden"
				>
					{expanded ? 'Show less' : 'Show more'}
				</button>
			) : null}
		</div>
	)
}
