import { DndContext, closestCenter, type DragEndEvent } from '@dnd-kit/core'
import {
	SortableContext,
	useSortable,
	verticalListSortingStrategy,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { useId, useRef, useState, useEffect } from 'react'
import { useSortableList } from '#app/hooks/use-sortable-list.ts'
import { type RowErrors } from '#app/utils/list-errors.ts'
import { cn } from '#app/utils/misc.tsx'
import {
	HEADING_NAME_REQUIRED_MESSAGE,
	INGREDIENT_NAME_REQUIRED_MESSAGE,
} from '#app/utils/recipe-validation.ts'
import { ErrorList, withoutRemoveOffer } from './forms.tsx'
import { Button } from './ui/button.tsx'
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from './ui/dropdown-menu.tsx'
import { Icon } from './ui/icon.tsx'
import { Input } from './ui/input.tsx'
import { ResponsiveOverlay } from './ui/responsive-overlay.tsx'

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

export type IngredientFieldValue = {
	id?: string
	name: string
	amount?: string
	unit?: string
	notes?: string
	isHeading?: boolean
	linkedRecipeId?: string
	linkedRecipeTitle?: string
	/** Stable key for DnD that persists across re-renders */
	sortKey?: string
}

type IngredientFieldsProps = {
	allowRecipeLinks?: boolean
	ingredients: IngredientFieldValue[]
	onChange: (ingredients: IngredientFieldValue[]) => void
	/** Exclude this recipe from the link picker (prevents self-linking) */
	excludeRecipeId?: string
	/** Each row's errors by its position, then by field (list-errors.ts). */
	rowErrors?: ReadonlyArray<RowErrors | undefined>
}

const ROW_FIELDS = ['name', 'amount', 'unit', 'notes'] as const

/**
 * A row's messages, its fields' in the order they show. The only row cannot
 * be removed, so its messages do not offer to.
 */
function rowMessages(errors: RowErrors | undefined, canRemove = true) {
	if (!errors) return []
	const known: string[] = ROW_FIELDS.flatMap((field) => errors[field] ?? [])
	const other = Object.entries(errors)
		.filter(([field]) => !(ROW_FIELDS as readonly string[]).includes(field))
		.flatMap(([, messages]) => messages)
	const messages = [...known, ...other]
	return canRemove ? messages : messages.map(withoutRemoveOffer)
}

/** Marks a row's field invalid and points it at the row's messages. */
function invalidProps(
	errors: RowErrors | undefined,
	field: string,
	errorId: string,
) {
	return errors?.[field]?.length
		? { 'aria-invalid': true as const, 'aria-describedby': errorId }
		: {}
}

function getSortKey() {
	return `sort-${Math.random().toString(36).slice(2)}`
}

function ensureSortKeys(
	ingredients: IngredientFieldValue[],
	fallbackPrefix: string,
): IngredientFieldValue[] {
	return ingredients.map((ing, index) =>
		ing.sortKey
			? ing
			: { ...ing, sortKey: ing.id ?? `${fallbackPrefix}-${index}` },
	)
}

function ingredientSummary(ing: IngredientFieldValue): string {
	const parts: string[] = []
	if (ing.amount) parts.push(ing.amount)
	if (ing.unit) parts.push(ing.unit)
	parts.push(ing.name || 'Untitled ingredient')
	let summary = parts.join(' ')
	if (ing.notes) summary += `, ${ing.notes}`
	return summary
}

export function IngredientFields({
	ingredients: rawIngredients,
	allowRecipeLinks = true,
	onChange,
	excludeRecipeId,
	rowErrors,
}: IngredientFieldsProps) {
	const baseId = useId()
	// `useId` is stable across parent renders and hydration. A random fallback
	// here would remount every initial row until its first edit persisted a key.
	const ingredients = ensureSortKeys(rawIngredients, `${baseId}-ingredient`)
	const [expandedKeys, setExpandedKeys] = useState<Set<string>>(
		() =>
			new Set(
				ingredients
					.filter((ingredient) => !ingredient.name)
					.map((ingredient) => ingredient.sortKey!),
			),
	)
	// Fields a heading can't carry, stashed on convert-to-heading so an
	// accidental tap is reversible until the form is submitted
	const stashedFieldsRef = useRef(
		new Map<
			string,
			Pick<
				IngredientFieldValue,
				'amount' | 'unit' | 'notes' | 'linkedRecipeId' | 'linkedRecipeTitle'
			>
		>(),
	)

	const toggleExpanded = (sortKey: string) => {
		setExpandedKeys((prev) => {
			const next = new Set(prev)
			if (next.has(sortKey)) {
				next.delete(sortKey)
			} else {
				next.add(sortKey)
			}
			return next
		})
	}

	const listRef = useRef<HTMLDivElement>(null)
	const focusKeyRef = useRef<string | null>(null)

	function scrollToLastItem() {
		requestAnimationFrame(() => {
			const last = listRef.current?.lastElementChild
			if (typeof last?.scrollIntoView === 'function') {
				last.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
			}
		})
	}

	useEffect(() => {
		const key = focusKeyRef.current
		if (!key) return
		const input = listRef.current?.querySelector<HTMLInputElement>(
			`[data-name-input="${key}"]`,
		)
		if (input) {
			focusKeyRef.current = null
			input.focus()
		}
	}, [rawIngredients])

	// Each ingredient's number among the ingredients, headings aside: it
	// tells the rows' fields apart for VoiceOver.
	const ingredientNumbers = new Map<string, number>()
	for (const ingredient of ingredients) {
		if (!ingredient.isHeading) {
			ingredientNumbers.set(ingredient.sortKey!, ingredientNumbers.size + 1)
		}
	}
	const sortable = useSortableList({
		ids: ingredients.map((ingredient) => ingredient.sortKey!),
		describe: (id) => {
			const row = ingredients.find((ingredient) => ingredient.sortKey === id)
			if (row?.isHeading) return `heading ${row.name || 'without a name'}`
			return row?.name || `ingredient ${ingredientNumbers.get(String(id))}`
		},
	})

	const addIngredient = () => {
		const key = getSortKey()
		focusKeyRef.current = key
		onChange([
			...ingredients,
			{ name: '', amount: '', unit: '', notes: '', sortKey: key },
		])
		setExpandedKeys((prev) => new Set(prev).add(key))
		scrollToLastItem()
	}

	const addHeading = () => {
		const key = getSortKey()
		focusKeyRef.current = key
		onChange([...ingredients, { name: '', isHeading: true, sortKey: key }])
		setExpandedKeys((prev) => new Set(prev).add(key))
		scrollToLastItem()
	}

	const focusRow = (targetSortKey: string | null) => {
		const refocus = (attemptsLeft: number) => {
			if (targetSortKey) {
				const target = Array.from(
					listRef.current?.querySelectorAll<HTMLButtonElement>(
						'[data-row-menu]',
					) ?? [],
				).find((el) => el.getAttribute('data-row-menu') === targetSortKey)
				if (target) {
					target.focus()
					return
				}
			} else {
				const addButton = Array.from(
					listRef.current?.parentElement?.parentElement?.querySelectorAll<HTMLButtonElement>(
						'button',
					) ?? [],
				).find((btn) => btn.textContent?.trim() === 'Add ingredient')
				if (addButton) {
					addButton.focus()
					return
				}
			}
			if (attemptsLeft > 0) {
				requestAnimationFrame(() => refocus(attemptsLeft - 1))
			}
		}
		requestAnimationFrame(() => refocus(3))
	}

	const removeIngredient = (index: number) => {
		if (ingredients.length > 1) {
			const nextRow = ingredients[index + 1] ?? ingredients[index - 1]
			onChange(ingredients.filter((_, i) => i !== index))
			focusRow(nextRow?.sortKey ?? null)
		}
	}

	const updateIngredient = (
		index: number,
		field: keyof IngredientFieldValue,
		value: string | boolean,
	) => {
		const updated = [...ingredients]
		const current = updated[index]
		if (current) {
			updated[index] = { ...current, [field]: value }
			onChange(updated)
		}
	}

	const linkRecipe = (index: number, recipeId: string, recipeTitle: string) => {
		const updated = [...ingredients]
		const current = updated[index]
		if (current) {
			updated[index] = {
				...current,
				linkedRecipeId: recipeId,
				linkedRecipeTitle: recipeTitle,
			}
			onChange(updated)
		}
	}

	const unlinkRecipe = (index: number) => {
		const updated = [...ingredients]
		const current = updated[index]
		if (current) {
			updated[index] = {
				...current,
				linkedRecipeId: undefined,
				linkedRecipeTitle: undefined,
			}
			onChange(updated)
		}
	}

	const convertToIngredient = (index: number) => {
		const updated = [...ingredients]
		const current = updated[index]
		if (current) {
			const stashed = stashedFieldsRef.current.get(current.sortKey!)
			stashedFieldsRef.current.delete(current.sortKey!)
			updated[index] = { ...current, ...stashed, isHeading: false }
			setExpandedKeys((prev) => new Set(prev).add(current.sortKey!))
			onChange(updated)
			focusRow(current.sortKey!)
		}
	}

	const convertToHeading = (index: number) => {
		const updated = [...ingredients]
		const current = updated[index]
		if (current) {
			// Headings carry only a name: drop amount/unit/notes/link, but
			// stash them so converting back restores the row untouched
			stashedFieldsRef.current.set(current.sortKey!, {
				amount: current.amount,
				unit: current.unit,
				notes: current.notes,
				linkedRecipeId: current.linkedRecipeId,
				linkedRecipeTitle: current.linkedRecipeTitle,
			})
			updated[index] = {
				id: current.id,
				sortKey: current.sortKey,
				name: current.name,
				isHeading: true,
			}
			onChange(updated)
			focusRow(current.sortKey!)
		}
	}

	function handleDragEnd(event: DragEndEvent) {
		const { active, over } = event
		if (!over || active.id === over.id) return

		const oldIndex = ingredients.findIndex((i) => i.sortKey === active.id)
		const newIndex = ingredients.findIndex((i) => i.sortKey === over.id)
		if (oldIndex === -1 || newIndex === -1) return

		const updated = [...ingredients]
		const [moved] = updated.splice(oldIndex, 1)
		updated.splice(newIndex, 0, moved!)
		onChange(updated)
	}

	const moveIngredient = (
		fromIndex: number,
		toIndex: number,
		sortKey: string,
	) => {
		if (toIndex < 0 || toIndex >= ingredients.length || fromIndex === toIndex) {
			return
		}
		const updated = [...ingredients]
		const [moved] = updated.splice(fromIndex, 1)
		updated.splice(toIndex, 0, moved!)
		onChange(updated)
		focusRow(sortKey)
	}

	const sortKeys = ingredients.map((i) => i.sortKey!)

	return (
		<div className="space-y-4">
			{/* dnd-kit adds its screen reader text after the list once it mounts.
			    Inside the stack it would take the stack's spacing and push the
			    list's end down 16px after the page has drawn. */}
			<div>
				<DndContext
					id={`${baseId}-dnd`}
					sensors={sortable.sensors}
					accessibility={sortable.accessibility}
					collisionDetection={closestCenter}
					onDragEnd={handleDragEnd}
				>
					<SortableContext
						items={sortKeys}
						strategy={verticalListSortingStrategy}
					>
						<div ref={listRef} className="divide-border divide-y">
							{ingredients.map((ingredient, index) => {
								const errors = rowErrors?.[index]
								// A row with an error stays open to show the field.
								const isExpanded =
									!ingredient.name ||
									expandedKeys.has(ingredient.sortKey!) ||
									rowMessages(errors).length > 0
								return ingredient.isHeading ? (
									<SortableHeadingRow
										key={ingredient.sortKey}
										sortKey={ingredient.sortKey!}
										ingredient={ingredient}
										errors={errors}
										onUpdate={(field, value) =>
											updateIngredient(index, field, value)
										}
										onRemove={() => removeIngredient(index)}
										canRemove={ingredients.length > 1}
										onConvertToIngredient={() => convertToIngredient(index)}
										canReorder={ingredients.length > 1}
										canMoveUp={index > 0}
										canMoveDown={index < ingredients.length - 1}
										onMoveUp={() =>
											moveIngredient(index, index - 1, ingredient.sortKey!)
										}
										onMoveDown={() =>
											moveIngredient(index, index + 1, ingredient.sortKey!)
										}
									/>
								) : (
									<SortableIngredientRow
										allowRecipeLinks={allowRecipeLinks}
										key={ingredient.sortKey}
										sortKey={ingredient.sortKey!}
										number={ingredientNumbers.get(ingredient.sortKey!)!}
										ingredient={ingredient}
										errors={errors}
										isExpanded={isExpanded}
										onToggleExpand={() => toggleExpanded(ingredient.sortKey!)}
										onUpdate={(field, value) =>
											updateIngredient(index, field, value)
										}
										onRemove={() => removeIngredient(index)}
										onLinkRecipe={(recipeId, recipeTitle) =>
											linkRecipe(index, recipeId, recipeTitle)
										}
										onUnlinkRecipe={() => unlinkRecipe(index)}
										onConvertToHeading={() => convertToHeading(index)}
										excludeRecipeId={excludeRecipeId}
										canRemove={ingredients.length > 1}
										canReorder={ingredients.length > 1}
										canMoveUp={index > 0}
										canMoveDown={index < ingredients.length - 1}
										onMoveUp={() =>
											moveIngredient(index, index - 1, ingredient.sortKey!)
										}
										onMoveDown={() =>
											moveIngredient(index, index + 1, ingredient.sortKey!)
										}
										onEnterAppend={addIngredient}
									/>
								)
							})}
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
					onClick={addIngredient}
				>
					<Icon name="plus" size="sm" />
					Add ingredient
				</Button>
				<Button
					type="button"
					variant="outline"
					size="sm"
					className="text-base"
					onClick={addHeading}
				>
					<Icon name="plus" size="sm" />
					Add heading
				</Button>
			</div>
		</div>
	)
}

function SortableIngredientRow({
	allowRecipeLinks,
	sortKey,
	number,
	ingredient,
	errors,
	isExpanded,
	onToggleExpand,
	onUpdate,
	onRemove,
	onLinkRecipe,
	onUnlinkRecipe,
	onConvertToHeading,
	excludeRecipeId,
	canRemove,
	canReorder,
	canMoveUp,
	canMoveDown,
	onMoveUp,
	onMoveDown,
	onEnterAppend,
}: {
	sortKey: string
	/** Its place among the ingredients, from 1. */
	number: number
	ingredient: IngredientFieldValue
	errors?: RowErrors
	isExpanded: boolean
	onToggleExpand: () => void
	onUpdate: (field: keyof IngredientFieldValue, value: string) => void
	onRemove: () => void
	allowRecipeLinks: boolean
	onLinkRecipe: (recipeId: string, recipeTitle: string) => void
	onUnlinkRecipe: () => void
	onConvertToHeading: () => void
	excludeRecipeId?: string
	canRemove: boolean
	canReorder: boolean
	canMoveUp: boolean
	canMoveDown: boolean
	onMoveUp: () => void
	onMoveDown: () => void
	onEnterAppend: () => void
}) {
	const id = useId()
	const errorId = `${id}-errors`
	const movingFocusRef = useRef(false)
	const hasExtraContent = Boolean(
		ingredient.notes?.trim() ||
		ingredient.linkedRecipeId ||
		errors?.notes?.length ||
		errors?.linkedRecipeId?.length,
	)
	const [extrasOpen, setExtrasOpen] = useState(hasExtraContent)
	const showExtras = extrasOpen || hasExtraContent
	const {
		attributes,
		listeners,
		setNodeRef,
		transform,
		transition,
		isDragging,
	} = useSortable({ id: sortKey })

	const style = {
		transform: CSS.Transform.toString(transform),
		transition,
	}

	return (
		<div
			ref={setNodeRef}
			style={style}
			className={cn(
				'phone:first:pt-2 phone:last:pb-2 rounded-lg py-2 first:pt-0 last:pb-0',
				isDragging && 'shadow-warm-lg z-10 opacity-80',
			)}
		>
			{isExpanded ? (
				<div className="space-y-2 py-1">
					<div className="flex items-center gap-1">
						<button
							type="button"
							// 44px to grab with a thumb; the negative margins keep the row's
							// height. Hold to pick up; a swipe still scrolls.
							className="text-muted-foreground/70 hover:text-muted-foreground active:bg-muted -my-1.5 -ml-1.5 flex size-11 shrink-0 cursor-grab touch-manipulation items-center justify-center rounded-md select-none active:cursor-grabbing"
							aria-label={`Reorder ingredient ${number}`}
							{...attributes}
							{...listeners}
						>
							<DragGripIcon />
						</button>
						{ingredient.name && (
							<button
								type="button"
								onClick={onToggleExpand}
								className="text-muted-foreground/60 hover:text-muted-foreground -my-1.5 flex size-11 items-center justify-center rounded-md"
								aria-label="Collapse ingredient"
							>
								<Icon name="chevron-down" size="sm" />
							</button>
						)}
						<div className="flex-1" />
						<DropdownMenu>
							<DropdownMenuTrigger asChild>
								<Button
									type="button"
									variant="ghost"
									size="icon"
									data-row-menu={sortKey}
									className="-my-1.5 shrink-0"
									aria-label={`Ingredient ${number} actions`}
								>
									<Icon name="dots-horizontal" size="sm" />
								</Button>
							</DropdownMenuTrigger>
							<DropdownMenuContent
								align="end"
								onCloseAutoFocus={(event) => {
									if (movingFocusRef.current) {
										event.preventDefault()
										movingFocusRef.current = false
									}
								}}
							>
								<DropdownMenuItem
									onSelect={() => {
										movingFocusRef.current = true
										onConvertToHeading()
									}}
								>
									Make heading
								</DropdownMenuItem>
								{canReorder ? (
									<>
										<DropdownMenuItem
											disabled={!canMoveUp}
											onSelect={() => {
												movingFocusRef.current = true
												onMoveUp()
											}}
										>
											Move up
										</DropdownMenuItem>
										<DropdownMenuItem
											disabled={!canMoveDown}
											onSelect={() => {
												movingFocusRef.current = true
												onMoveDown()
											}}
										>
											Move down
										</DropdownMenuItem>
									</>
								) : null}
								<DropdownMenuSeparator />
								<DropdownMenuItem
									variant="destructive"
									disabled={!canRemove}
									onSelect={() => {
										movingFocusRef.current = true
										onRemove()
									}}
								>
									Remove
								</DropdownMenuItem>
							</DropdownMenuContent>
						</DropdownMenu>
					</div>
					<div className="grid grid-cols-[5rem_4.5rem_minmax(0,1fr)] items-center gap-2 sm:grid-cols-[5.5rem_5.5rem_minmax(0,1fr)]">
						<Input
							id={`${id}-amount`}
							placeholder="Amount"
							aria-label={`Ingredient ${number} amount`}
							{...invalidProps(errors, 'amount', errorId)}
							enterKeyHint="next"
							value={ingredient.amount ?? ''}
							onChange={(e) => onUpdate('amount', e.target.value)}
						/>
						<Input
							id={`${id}-unit`}
							placeholder="Unit"
							aria-label={`Ingredient ${number} unit`}
							{...invalidProps(errors, 'unit', errorId)}
							autoCapitalize="none"
							autoCorrect="off"
							enterKeyHint="next"
							value={ingredient.unit ?? ''}
							onChange={(e) => onUpdate('unit', e.target.value)}
						/>
						<Input
							id={`${id}-name`}
							data-name-input={sortKey}
							placeholder="Ingredient name"
							aria-label={`Ingredient ${number} name`}
							{...invalidProps(errors, 'name', errorId)}
							enterKeyHint="next"
							value={ingredient.name}
							onChange={(e) => onUpdate('name', e.target.value)}
							onKeyDown={(e) => {
								if (
									e.key === 'Enter' &&
									!e.nativeEvent.isComposing &&
									!e.shiftKey &&
									!e.metaKey &&
									!e.ctrlKey &&
									!e.altKey &&
									ingredient.name.trim()
								) {
									e.preventDefault()
									onEnterAppend()
								}
							}}
						/>
					</div>
					{showExtras ? (
						<div className="space-y-2 pt-0.5">
							<Input
								id={`${id}-notes`}
								placeholder="Notes (e.g., diced)"
								aria-label={`Ingredient ${number} notes`}
								{...invalidProps(errors, 'notes', errorId)}
								enterKeyHint="next"
								value={ingredient.notes ?? ''}
								onChange={(e) => onUpdate('notes', e.target.value)}
							/>
							{allowRecipeLinks && (
								<RecipeLinkPicker
									linkedRecipeId={ingredient.linkedRecipeId}
									linkedRecipeTitle={ingredient.linkedRecipeTitle}
									onLink={onLinkRecipe}
									onUnlink={onUnlinkRecipe}
									excludeRecipeId={excludeRecipeId}
								/>
							)}
						</div>
					) : null}
					<ErrorList
						id={errorId}
						errors={rowMessages(errors, canRemove)}
						// An error with no field of its own (a gone linked
						// Recipe) takes focus on the message.
						focusable={Object.keys(errors ?? {}).some(
							(field) => !(ROW_FIELDS as readonly string[]).includes(field),
						)}
					/>
					{!showExtras ? (
						<button
							type="button"
							aria-expanded={false}
							onClick={() => setExtrasOpen(true)}
							className="text-muted-foreground hover:text-foreground text-label relative flex min-h-9 items-center gap-1 rounded-md px-1 font-medium transition-colors before:absolute before:inset-x-0 before:-top-1 before:-bottom-1 before:content-['']"
						>
							<Icon name="plus" size="xs" />
							{allowRecipeLinks ? 'Note / link' : 'Note'}
						</button>
					) : null}
				</div>
			) : (
				<div className="flex items-center gap-2">
					<button
						type="button"
						// 44px to grab with a thumb; the negative margins keep the row's
						// height. Hold to pick up; a swipe still scrolls.
						className="text-muted-foreground/70 hover:text-muted-foreground active:bg-muted -my-1.5 -ml-1.5 flex size-11 shrink-0 cursor-grab touch-manipulation items-center justify-center rounded-md select-none active:cursor-grabbing"
						aria-label={`Reorder ingredient ${number}`}
						{...attributes}
						{...listeners}
					>
						<DragGripIcon />
					</button>
					<button
						type="button"
						onClick={onToggleExpand}
						// The row's full height, like its 44px neighbours. It reads at
						// an item's size, on a phone in a 52px row.
						className="text-foreground phone:min-h-12 text-item-name -my-1.5 flex min-h-11 min-w-0 flex-1 items-center gap-2 text-left"
					>
						<Icon
							name="chevron-down"
							size="sm"
							className="text-muted-foreground/60 shrink-0 -rotate-90"
						/>
						<span className="truncate">{ingredientSummary(ingredient)}</span>
						{ingredient.linkedRecipeTitle && (
							<Icon name="link-2" size="sm" className="text-primary shrink-0" />
						)}
					</button>
					<Button
						type="button"
						variant="ghost"
						size="icon"
						onClick={onRemove}
						disabled={!canRemove}
						className={cn('-my-1.5 shrink-0', !canRemove && 'opacity-30')}
						aria-label="Remove ingredient"
					>
						<Icon name="cross-1" size="sm" />
					</Button>
				</div>
			)}
		</div>
	)
}

function RecipeLinkPicker({
	linkedRecipeId,
	linkedRecipeTitle,
	onLink,
	onUnlink,
	excludeRecipeId,
}: {
	linkedRecipeId?: string
	linkedRecipeTitle?: string
	onLink: (recipeId: string, recipeTitle: string) => void
	onUnlink: () => void
	excludeRecipeId?: string
}) {
	const [open, setOpen] = useState(false)
	const [query, setQuery] = useState('')
	const [results, setResults] = useState<Array<{ id: string; title: string }>>(
		[],
	)
	const [isSearching, setIsSearching] = useState(false)
	const requestSeqRef = useRef(0)
	const inputRef = useRef<HTMLInputElement>(null)
	// Where focus lands once a picked Recipe's sheet has left.
	const removeLinkRef = useRef<HTMLButtonElement>(null)
	const sheetTitleId = useId()

	useEffect(() => {
		if (!open) {
			requestSeqRef.current++
			setIsSearching(false)
			return
		}
		const trimmed = query.trim()
		if (trimmed.length < 2) {
			requestSeqRef.current++
			setResults([])
			setIsSearching(false)
			return
		}
		const seq = ++requestSeqRef.current
		const controller = new AbortController()
		setIsSearching(true)
		const timer = setTimeout(() => {
			const params = new URLSearchParams({ q: trimmed })
			if (excludeRecipeId) params.set('exclude', excludeRecipeId)
			void fetch(`/resources/recipe-search?${params}`, {
				signal: controller.signal,
			})
				.then(async (response) => {
					if (!response.ok) return { recipes: [] }
					return (await response.json()) as {
						recipes?: Array<{ id: string; title: string }>
					}
				})
				.then((data) => {
					if (seq !== requestSeqRef.current) return
					setResults(data.recipes ?? [])
					setIsSearching(false)
				})
				.catch((error) => {
					if (
						seq !== requestSeqRef.current ||
						(error instanceof DOMException && error.name === 'AbortError')
					) {
						return
					}
					setResults([])
					setIsSearching(false)
				})
		}, 200)
		return () => {
			clearTimeout(timer)
			controller.abort()
		}
	}, [open, query, excludeRecipeId])

	useEffect(() => {
		if (open) {
			setTimeout(() => inputRef.current?.focus(), 0)
		}
	}, [open])

	const linked = linkedRecipeId && linkedRecipeTitle
	const linkedBox = linked ? (
		<div className="flex items-center gap-2 rounded-md border px-3 py-2">
			<Icon name="link-2" size="sm" className="text-primary shrink-0" />
			<span className="min-w-0 flex-1 truncate text-base">
				{linkedRecipeTitle}
			</span>
			<button
				ref={removeLinkRef}
				type="button"
				onClick={onUnlink}
				className="text-muted-foreground hover:text-foreground-destructive -my-2 -mr-2 flex size-11 shrink-0 items-center justify-center"
				aria-label="Remove Recipe link"
			>
				<Icon name="cross-1" size="sm" />
			</button>
		</div>
	) : null

	const renderSearch = (inSheet: boolean) => (
		<>
			<Input
				ref={inputRef}
				placeholder="Search Recipes…"
				aria-label="Search Recipes"
				inputMode="search"
				enterKeyHint="search"
				value={query}
				onChange={(e) => {
					setQuery(e.target.value)
				}}
				className="mb-2"
			/>
			{query.trim().length < 2 ? (
				<p className="text-muted-foreground text-label px-2 py-3 text-center">
					Type to search your Recipes
				</p>
			) : isSearching ? (
				<p className="text-muted-foreground text-label px-2 py-3 text-center">
					Searching…
				</p>
			) : results.length === 0 ? (
				<p className="text-muted-foreground text-label px-2 py-3 text-center">
					No Recipes found
				</p>
			) : (
				<ul className={cn(!inSheet && 'max-h-48 overflow-y-auto')}>
					{results.map((recipe) => (
						<li key={recipe.id}>
							<button
								type="button"
								className={cn(
									'hover:bg-muted phone:min-h-11 w-full rounded-md px-2 py-1.5 text-left',
									// A name reads at 17px in the sheet. The 288px popover
									// keeps 14px, where 17px would wrap a long name to three
									// lines.
									inSheet ? 'text-item-name min-h-11' : 'text-sm',
								)}
								onClick={() => {
									onLink(recipe.id, recipe.title)
									setOpen(false)
								}}
							>
								{recipe.title}
							</button>
						</li>
					))}
				</ul>
			)}
		</>
	)

	return (
		<>
			{linkedBox}
			{/* Stays mounted beside the linked Recipe, so a pick still sees the
			    sheet leave. BottomSheet renders on the body, out of the Recipe
			    form (Enter in the search would submit it) and the sortable
			    row. */}
			<ResponsiveOverlay
				open={open}
				onOpenChange={(nextOpen) => {
					if (nextOpen) {
						// The last search clears here, not on close, so a sheet
						// leaves as it was.
						setQuery('')
					}
					setOpen(nextOpen)
				}}
				trigger={
					linked ? undefined : (
						<button
							type="button"
							// Small to the eye, 44px to the thumb: the tap area reaches
							// into the gap above and the row's padding below.
							className="text-muted-foreground hover:text-foreground relative flex items-center gap-1.5 rounded-md px-1 py-1 text-base transition-colors before:absolute before:inset-x-0 before:-top-2 before:-bottom-3 before:content-['']"
						>
							<Icon name="link-2" size="sm" />
							Link Recipe
						</button>
					)
				}
				labelledBy={sheetTitleId}
				title="Link a Recipe"
				initialFocusRef={inputRef}
				returnFocusRef={removeLinkRef}
				align="start"
				popoverClassName="w-72 p-2"
			>
				{({ inSheet }) => renderSearch(inSheet)}
			</ResponsiveOverlay>
		</>
	)
}

function SortableHeadingRow({
	sortKey,
	ingredient,
	errors,
	onUpdate,
	onRemove,
	canRemove,
	onConvertToIngredient,
	canReorder,
	canMoveUp,
	canMoveDown,
	onMoveUp,
	onMoveDown,
}: {
	sortKey: string
	ingredient: IngredientFieldValue
	errors?: RowErrors
	onUpdate: (field: keyof IngredientFieldValue, value: string) => void
	onRemove: () => void
	canRemove: boolean
	onConvertToIngredient: () => void
	canReorder: boolean
	canMoveUp: boolean
	canMoveDown: boolean
	onMoveUp: () => void
	onMoveDown: () => void
}) {
	const id = useId()
	const errorId = `${id}-errors`
	const movingFocusRef = useRef(false)
	// The save schema says "ingredient" for any row; this one is a heading.
	const messages = rowMessages(
		errors &&
			Object.fromEntries(
				Object.entries(errors).map(([field, list]) => [
					field,
					list.map((message) =>
						message === INGREDIENT_NAME_REQUIRED_MESSAGE
							? HEADING_NAME_REQUIRED_MESSAGE
							: message,
					),
				]),
			),
		canRemove,
	)
	const {
		attributes,
		listeners,
		setNodeRef,
		transform,
		transition,
		isDragging,
	} = useSortable({ id: sortKey })

	const style = {
		transform: CSS.Transform.toString(transform),
		transition,
	}

	return (
		<div
			ref={setNodeRef}
			style={style}
			className={cn(
				'flex flex-col gap-1 pt-4 pb-3 first:pt-2 last:pb-2',
				isDragging && 'shadow-warm-lg z-10 opacity-80',
			)}
		>
			<div className="flex items-center gap-1">
				<button
					type="button"
					// 44px to grab with a thumb; the negative margins keep the row's
					// height. Hold to pick up; a swipe still scrolls.
					className="text-muted-foreground/70 hover:text-muted-foreground active:bg-muted -my-1.5 -ml-1.5 flex size-11 shrink-0 cursor-grab touch-manipulation items-center justify-center rounded-md select-none active:cursor-grabbing"
					aria-label="Reorder heading"
					{...attributes}
					{...listeners}
				>
					<DragGripIcon />
				</button>
				<Input
					id={`${id}-heading`}
					data-name-input={sortKey}
					placeholder="Section heading (e.g., Polenta, Sauce)"
					aria-label="Section heading"
					{...invalidProps(errors, 'name', errorId)}
					value={ingredient.name}
					onChange={(e) => onUpdate('name', e.target.value)}
					className="min-w-0 flex-1 font-semibold"
				/>
				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<Button
							type="button"
							variant="ghost"
							size="icon"
							data-row-menu={sortKey}
							className="-my-1.5 shrink-0"
							aria-label="Heading actions"
						>
							<Icon name="dots-horizontal" size="sm" />
						</Button>
					</DropdownMenuTrigger>
					<DropdownMenuContent
						align="end"
						onCloseAutoFocus={(event) => {
							if (movingFocusRef.current) {
								event.preventDefault()
								movingFocusRef.current = false
							}
						}}
					>
						<DropdownMenuItem
							onSelect={() => {
								movingFocusRef.current = true
								onConvertToIngredient()
							}}
						>
							Make ingredient
						</DropdownMenuItem>
						{canReorder ? (
							<>
								<DropdownMenuItem
									disabled={!canMoveUp}
									onSelect={() => {
										movingFocusRef.current = true
										onMoveUp()
									}}
								>
									Move up
								</DropdownMenuItem>
								<DropdownMenuItem
									disabled={!canMoveDown}
									onSelect={() => {
										movingFocusRef.current = true
										onMoveDown()
									}}
								>
									Move down
								</DropdownMenuItem>
							</>
						) : null}
						<DropdownMenuSeparator />
						<DropdownMenuItem
							variant="destructive"
							disabled={!canRemove}
							onSelect={() => {
								movingFocusRef.current = true
								onRemove()
							}}
						>
							Remove
						</DropdownMenuItem>
					</DropdownMenuContent>
				</DropdownMenu>
			</div>
			{messages.length ? (
				<div className="pt-1">
					<ErrorList id={errorId} errors={messages} />
				</div>
			) : null}
		</div>
	)
}
