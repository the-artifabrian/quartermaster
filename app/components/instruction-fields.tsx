import { DndContext, closestCenter, type DragEndEvent } from '@dnd-kit/core'
import {
	SortableContext,
	useSortable,
	verticalListSortingStrategy,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { useEffect, useId, useRef } from 'react'
import { useSortableList } from '#app/hooks/use-sortable-list.ts'
import { type RowErrors } from '#app/utils/list-errors.ts'
import { cn } from '#app/utils/misc.tsx'
import { ErrorList, withoutRemoveOffer } from './forms.tsx'
import { Button } from './ui/button.tsx'
import { Icon } from './ui/icon.tsx'
import { Textarea } from './ui/textarea.tsx'

function DragGripIcon({ className }: { className?: string }) {
	return (
		<svg
			viewBox="0 0 15 15"
			fill="currentColor"
			aria-hidden="true"
			className={cn('size-4 shrink-0', className)}
		>
			<circle cx="5.5" cy="3.5" r="1" />
			<circle cx="9.5" cy="3.5" r="1" />
			<circle cx="5.5" cy="7.5" r="1" />
			<circle cx="9.5" cy="7.5" r="1" />
			<circle cx="5.5" cy="11.5" r="1" />
			<circle cx="9.5" cy="11.5" r="1" />
		</svg>
	)
}

export type InstructionFieldValue = {
	id?: string
	content: string
	/** Stable key for DnD that persists across re-renders */
	sortKey?: string
}

type InstructionFieldsProps = {
	instructions: InstructionFieldValue[]
	onChange: (instructions: InstructionFieldValue[]) => void
	/** Each step's errors by its position, then by field (list-errors.ts). */
	rowErrors?: ReadonlyArray<RowErrors | undefined>
}

function getSortKey() {
	return `sort-${Math.random().toString(36).slice(2)}`
}

function ensureSortKeys(
	instructions: InstructionFieldValue[],
	fallbackPrefix: string,
): InstructionFieldValue[] {
	return instructions.map((ins, index) =>
		ins.sortKey
			? ins
			: { ...ins, sortKey: ins.id ?? `${fallbackPrefix}-${index}` },
	)
}

export function InstructionFields({
	instructions: rawInstructions,
	onChange,
	rowErrors,
}: InstructionFieldsProps) {
	const dndId = useId()
	// Keep untouched initial rows mounted through unrelated form re-renders.
	const instructions = ensureSortKeys(rawInstructions, `${dndId}-instruction`)

	const listRef = useRef<HTMLDivElement>(null)
	const focusKeyRef = useRef<string | null>(null)

	useEffect(() => {
		const key = focusKeyRef.current
		if (!key) return
		const textarea = listRef.current?.querySelector<HTMLTextAreaElement>(
			`[data-step-input="${key}"]`,
		)
		if (textarea) {
			focusKeyRef.current = null
			if (typeof textarea.scrollIntoView === 'function') {
				textarea.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
			}
			textarea.focus()
		}
	}, [rawInstructions])

	const sortable = useSortableList({
		ids: instructions.map((instruction) => instruction.sortKey!),
		describe: (id) =>
			`step ${instructions.findIndex((step) => step.sortKey === id) + 1}`,
	})

	const addInstruction = () => {
		const key = getSortKey()
		focusKeyRef.current = key
		onChange([...instructions, { content: '', sortKey: key }])
	}

	const removeInstruction = (index: number) => {
		if (instructions.length > 1) {
			onChange(instructions.filter((_, i) => i !== index))
		}
	}

	const updateInstruction = (index: number, content: string) => {
		const updated = [...instructions]
		updated[index] = { ...updated[index], content }
		onChange(updated)
	}

	function handleDragEnd(event: DragEndEvent) {
		const { active, over } = event
		if (!over || active.id === over.id) return

		const oldIndex = instructions.findIndex((i) => i.sortKey === active.id)
		const newIndex = instructions.findIndex((i) => i.sortKey === over.id)
		if (oldIndex === -1 || newIndex === -1) return

		const updated = [...instructions]
		const [moved] = updated.splice(oldIndex, 1)
		updated.splice(newIndex, 0, moved!)
		onChange(updated)
	}

	const moveInstruction = (
		fromIndex: number,
		toIndex: number,
		sortKey: string,
		preferred: 'up' | 'down',
	) => {
		if (
			toIndex < 0 ||
			toIndex >= instructions.length ||
			fromIndex === toIndex
		) {
			return
		}
		const updated = [...instructions]
		const [moved] = updated.splice(fromIndex, 1)
		updated.splice(toIndex, 0, moved!)
		onChange(updated)
		const twin = preferred === 'up' ? 'down' : 'up'
		const refocus = (attemptsLeft: number) => {
			const find = (direction: 'up' | 'down') =>
				listRef.current?.querySelector<HTMLButtonElement>(
					`[data-move-${direction}="${sortKey}"]:not(:disabled)`,
				)
			const target = find(preferred) ?? find(twin)
			if (target) {
				target.focus()
				return
			}
			if (attemptsLeft > 0) {
				requestAnimationFrame(() => refocus(attemptsLeft - 1))
			}
		}
		requestAnimationFrame(() => refocus(3))
	}

	const sortKeys = instructions.map((i) => i.sortKey!)

	return (
		<div className="space-y-4">
			{/* dnd-kit adds its screen reader text after the list once it mounts.
			    Inside the stack it would take the stack's spacing and push the
			    list's end down 16px after the page has drawn. */}
			<div>
				<DndContext
					id={dndId}
					sensors={sortable.sensors}
					accessibility={sortable.accessibility}
					collisionDetection={closestCenter}
					onDragEnd={handleDragEnd}
				>
					<SortableContext
						items={sortKeys}
						strategy={verticalListSortingStrategy}
					>
						<div ref={listRef} className="space-y-3">
							{instructions.map((instruction, index) => (
								<SortableInstructionRow
									key={instruction.sortKey}
									sortKey={instruction.sortKey!}
									instruction={instruction}
									errors={rowErrors?.[index]}
									index={index}
									onUpdate={(content) => updateInstruction(index, content)}
									onRemove={() => removeInstruction(index)}
									canRemove={instructions.length > 1}
									canReorder={instructions.length > 1}
									canMoveUp={index > 0}
									canMoveDown={index < instructions.length - 1}
									onMoveUp={() =>
										moveInstruction(
											index,
											index - 1,
											instruction.sortKey!,
											'up',
										)
									}
									onMoveDown={() =>
										moveInstruction(
											index,
											index + 1,
											instruction.sortKey!,
											'down',
										)
									}
								/>
							))}
						</div>
					</SortableContext>
				</DndContext>
			</div>

			<div className="flex flex-wrap gap-2 sm:justify-end">
				<Button
					type="button"
					variant="outline"
					size="sm"
					className="text-base"
					onClick={addInstruction}
				>
					<Icon name="plus" size="sm" />
					Add step
				</Button>
			</div>
		</div>
	)
}

function SortableInstructionRow({
	sortKey,
	instruction,
	errors,
	index,
	onUpdate,
	onRemove,
	canRemove,
	canReorder,
	canMoveUp,
	canMoveDown,
	onMoveUp,
	onMoveDown,
}: {
	sortKey: string
	instruction: InstructionFieldValue
	errors?: RowErrors
	index: number
	onUpdate: (content: string) => void
	onRemove: () => void
	canRemove: boolean
	canReorder: boolean
	canMoveUp: boolean
	canMoveDown: boolean
	onMoveUp: () => void
	onMoveDown: () => void
}) {
	const {
		attributes,
		listeners,
		setNodeRef,
		transform,
		transition,
		isDragging,
	} = useSortable({ id: sortKey })
	const errorId = `${useId()}-errors`
	const messages = (errors ? Object.values(errors).flat() : []).map(
		(message) => (canRemove ? message : withoutRemoveOffer(message)),
	)

	const style = {
		transform: CSS.Transform.toString(transform),
		transition,
	}

	return (
		<div
			ref={setNodeRef}
			style={style}
			className={cn(
				'flex gap-3',
				isDragging && 'shadow-warm-lg z-10 opacity-80',
			)}
		>
			<div className="flex w-7 shrink-0 flex-col items-center">
				<span
					aria-hidden="true"
					className="text-step-number text-foreground pt-2 font-serif leading-none tabular-nums"
				>
					{index + 1}
				</span>
				<button
					type="button"
					// 44px to grab with a thumb, stacked below the numeral with no
					// overlap. Hold to pick up; a swipe still scrolls.
					className="text-muted-foreground/70 hover:text-muted-foreground active:bg-muted -mx-2 flex size-11 cursor-grab touch-manipulation items-center justify-center rounded-md select-none active:cursor-grabbing"
					aria-label={`Reorder step ${index + 1}`}
					{...attributes}
					{...listeners}
				>
					<DragGripIcon />
				</button>
			</div>
			<div className="flex-1">
				<Textarea
					data-step-input={sortKey}
					placeholder={`Step ${index + 1}`}
					aria-label={`Step ${index + 1}`}
					aria-invalid={messages.length ? true : undefined}
					aria-describedby={messages.length ? errorId : undefined}
					value={instruction.content}
					onChange={(e) => onUpdate(e.target.value)}
					rows={2}
					className="[field-sizing:content] resize-none"
				/>
				{messages.length ? (
					<div className="pt-1">
						<ErrorList id={errorId} errors={messages} />
					</div>
				) : null}
				{canReorder ? (
					<div className="flex items-center justify-end gap-1 pt-1">
						<Button
							type="button"
							variant="ghost"
							size="icon"
							data-move-up={sortKey}
							disabled={!canMoveUp}
							aria-label={`Move step ${index + 1} up`}
							onClick={onMoveUp}
							className={cn('-my-1.5', !canMoveUp && 'opacity-30')}
						>
							<Icon name="arrow-up" size="sm" />
						</Button>
						<Button
							type="button"
							variant="ghost"
							size="icon"
							data-move-down={sortKey}
							disabled={!canMoveDown}
							aria-label={`Move step ${index + 1} down`}
							onClick={onMoveDown}
							className={cn('-my-1.5', !canMoveDown && 'opacity-30')}
						>
							<Icon name="arrow-down" size="sm" />
						</Button>
					</div>
				) : null}
			</div>
			<Button
				type="button"
				variant="ghost"
				size="icon"
				onClick={onRemove}
				disabled={!canRemove}
				className={cn(!canRemove && 'opacity-30')}
				aria-label="Remove step"
			>
				<Icon name="cross-1" size="sm" />
			</Button>
		</div>
	)
}
