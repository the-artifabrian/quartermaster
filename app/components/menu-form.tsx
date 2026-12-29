import {
	getFormProps,
	getInputProps,
	getTextareaProps,
	useForm,
	type FieldMetadata,
	type FormMetadata,
} from '@conform-to/react'
import { getZodConstraint, parseWithZod } from '@conform-to/zod/v4'
import { createId } from '@paralleldrive/cuid2'
import { useEffect, useRef, useState } from 'react'
import { Form, useActionData } from 'react-router'
import {
	RecipePicker,
	type RecipePickerRecipe,
} from '#app/components/recipe-picker.tsx'
import { RecipeThumb } from '#app/components/recipe-selector.tsx'
import {
	formatScaleMultiplier,
	MenuBuilderSchema,
	ScaleMultiplierSchema,
	type MenuBuilderInput,
	type MenuItemInput,
	type MenuSectionInput,
	type MenuShoppingLineInput,
} from '#app/utils/menu-validation.ts'
import { isEditScreenDone } from '#app/utils/edit-screen.ts'
import { scaledYieldLabel } from '#app/utils/ingredient-plural.ts'
import { CREATED_IDS_FIELD, loadedIdsValue } from '#app/utils/loaded-rows.ts'
import { cn } from '#app/utils/misc.tsx'
import { getHistoryLog, resolveAfterSave } from '#app/utils/nav-back.ts'
import { historyIndex } from '#app/utils/nav-direction.ts'
import { haptic } from '#app/utils/shell-bridge.ts'
import {
	formatTargetYieldAmount,
	getTypedYield,
	scaleMultiplierToTargetYield,
} from '#app/utils/target-yield.ts'
import {
	ClientLeavesField,
	DiscardChangesGuard,
	useLeaveEditScreen,
} from './edit-screen.tsx'
import {
	ErrorList,
	Field,
	TextareaField,
	useFocusErrorOnFailedSave,
} from './forms.tsx'
import { keepReturnFromSaving, useNavBarForm } from './nav-bar.tsx'
import { Button } from './ui/button.tsx'
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from './ui/dropdown-menu.tsx'
import { Icon } from './ui/icon.tsx'
import { Input } from './ui/input.tsx'
import { Textarea } from './ui/textarea.tsx'

export type MenuBuilderShoppingLine = {
	name: string
	quantity: string | null
	unit: string | null
}

export type MenuBuilderItem =
	| {
			id: string
			kind: 'recipe'
			recipeId: string | null
			/** Frozen display title, which a missing card keeps showing. */
			recipeTitle: string
			scaleMultiplier: number
			note: string | null
	  }
	| {
			id: string
			kind: 'note'
			text: string
			shoppingLines: MenuBuilderShoppingLine[]
	  }

type MenuBuilderRecipeItem = Extract<MenuBuilderItem, { kind: 'recipe' }>

export type MenuBuilderSection = {
	id: string
	/** null = the headingless unnamed section; any section may gain or lose
	 * its name in place. */
	name: string | null
	items: MenuBuilderItem[]
}

type MenuFormProps = {
	menu?: {
		id: string
		title: string
		description?: string | null
		defaultGuestCount?: number | null
	}
	/**
	 * When present, the form edits the Menu's sections and Recipe/note cards
	 * too: the stored (or initial) sections plus the household Recipes the
	 * picker may add.
	 */
	builder?: {
		sections: MenuBuilderSection[]
		recipes: RecipePickerRecipe[]
	}
}

/**
 * The "Recipes" heading over the sections: a section heading as on the Recipe
 * form, in the serif.
 */
const recipesHeadingClass = 'text-recipe-section font-serif'

/** A small text button's label. */
const buttonLabelClass = 'text-base'

/**
 * Add Recipe and Add note under a section. Set a little tighter, the two sit
 * side by side in a tinted section on a 320px screen with room to spare.
 */
const phoneAddButtonClass = 'phone:gap-1.5 phone:px-2.5'

/** The id the nav bar's Save submits (the route handle's `navForm`). */
export const MENU_FORM_ID = 'menu-form'

export function MenuForm({ menu, builder }: MenuFormProps) {
	const actionData = useActionData<
		{ result: { error?: Record<string, string[]> } } | { done: string }
	>()
	const lastResult =
		actionData && 'result' in actionData ? actionData.result : undefined

	// One schema for both create and edit: `sections` is optional so legacy
	// metadata-only POSTs still parse cleanly.
	const [form, fields] = useForm({
		// The nav bar's Save submits the form by this id (route handle).
		id: MENU_FORM_ID,
		constraint: getZodConstraint(MenuBuilderSchema),
		lastResult: lastResult as any,
		onValidate({ formData }) {
			const submission = parseWithZod(formData, { schema: MenuBuilderSchema })
			// A Save that found errors (not a blur's revalidation).
			if (submission.status === 'error') focusErrorAfterRender()
			return submission
		},
		defaultValue: {
			title: menu?.title ?? '',
			description: menu?.description ?? '',
			defaultGuestCount: menu?.defaultGuestCount?.toString() ?? '',
			...(builder && {
				sections: builder.sections.map((section) => ({
					id: section.id,
					name: section.name ?? '',
					items: section.items.map((item) =>
						item.kind === 'note'
							? {
									id: item.id,
									kind: 'note',
									text: item.text,
									shoppingLines: item.shoppingLines.map((line) => ({
										name: line.name,
										quantity: line.quantity ?? '',
										unit: line.unit ?? '',
									})),
								}
							: (() => {
									return {
										id: item.id,
										kind: 'recipe',
										recipeId: item.recipeId ?? '',
										scaleMultiplier: formatScaleMultiplier(
											item.scaleMultiplier,
										),
										note: item.note ?? '',
									}
								})(),
					),
				})),
			}),
		},
		shouldRevalidate: 'onBlur',
		shouldValidate: 'onSubmit',
	})
	const focusErrorAfterRender = useFocusErrorOnFailedSave(
		MENU_FORM_ID,
		lastResult,
	)

	// A Save that went through leaves as if the screen was dismissed.
	const { leaving, leave } = useLeaveEditScreen()
	const done = isEditScreenDone(actionData) ? actionData.done : null
	useEffect(() => {
		if (!done) return
		// The server has the Save.
		haptic('success')
		leave(
			resolveAfterSave({ idx: historyIndex(), log: getHistoryLog(), to: done }),
		)
		// Once per answer.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [actionData])
	useNavBarForm(MENU_FORM_ID, { blocked: leaving })
	// The sections and cards this form loaded. Save removes only these when
	// they are left out, so one another member added meanwhile stays
	// (loaded-rows.ts).
	// Every id this form gives a new card or section, kept after it is
	// removed: an earlier Save whose answer was lost may have stored it, and
	// a replay then removes it too (loaded-rows.ts).
	const [createdIds, setCreatedIds] = useState<string[]>([])
	const newRowId = () => {
		const id = createId()
		setCreatedIds((ids) => [...ids, id])
		return id
	}
	const [loadedIds] = useState(() =>
		builder
			? {
					sections: loadedIdsValue(builder.sections),
					items: loadedIdsValue(
						builder.sections.flatMap((section) => section.items),
					),
				}
			: null,
	)

	return (
		<Form
			method="POST"
			{...getFormProps(form)}
			onKeyDown={(event) => keepReturnFromSaving(event, { titleSaves: !menu })}
			className="space-y-4"
		>
			<ClientLeavesField />
			{loadedIds && (
				<>
					<input
						type="hidden"
						name="loadedSectionIds"
						value={loadedIds.sections}
					/>
					<input type="hidden" name="loadedItemIds" value={loadedIds.items} />
					<input
						type="hidden"
						name={CREATED_IDS_FIELD}
						value={JSON.stringify(createdIds)}
					/>
				</>
			)}
			<DiscardChangesGuard
				formId={MENU_FORM_ID}
				description={
					menu
						? 'Your changes to this Menu won’t be saved.'
						: 'This Menu won’t be saved.'
				}
			/>
			{form.errors && form.errors.length > 0 && (
				<div className="border-destructive bg-destructive/5 rounded-lg border p-4">
					<ErrorList errors={form.errors} id={form.errorId} focusable />
				</div>
			)}

			<Field
				labelProps={{ children: 'Title' }}
				inputProps={{
					...getInputProps(fields.title, { type: 'text' }),
					placeholder: 'e.g. Terrace dinner',
					autoFocus: !menu,
				}}
				errors={fields.title.errors}
			/>

			<TextareaField
				labelProps={{
					children: 'Description',
				}}
				textareaProps={{
					...getInputProps(fields.description, { type: 'text' }),
					placeholder: 'What it’s for, like a birthday or Sunday lunch',
					rows: 3,
				}}
				errors={fields.description.errors}
			/>

			<Field
				className="max-w-48"
				labelProps={{
					children: 'Default guests',
				}}
				inputProps={{
					...getInputProps(fields.defaultGuestCount, { type: 'number' }),
					min: 1,
					max: 999,
					inputMode: 'numeric',
					enterKeyHint: 'done',
					placeholder: '—',
				}}
				errors={fields.defaultGuestCount.errors}
			/>

			{builder ? (
				<MenuSectionsBuilder
					form={form}
					fields={fields}
					builder={builder}
					newRowId={newRowId}
				/>
			) : null}
		</Form>
	)
}

type MenuFormMetadata = FormMetadata<MenuBuilderInput>
type MenuFormFields = ReturnType<MenuFormMetadata['getFieldset']>
type MenuSectionMetadata = FieldMetadata<MenuSectionInput>

/**
 * Paired labelled move up/down intent buttons. Reordering moves the row's DOM
 * node, which drops keyboard focus; refocusing the moved row's control
 * afterwards (or its twin once the row hits a boundary and this one disables)
 * lets a keyboard user keep pressing Enter to walk a row through the list.
 * The buttons are found again by accessible label (the row's title) because
 * conform regenerates its row keys (and so the DOM ids) whenever the form
 * revalidates, and the re-render lands asynchronously, so focus is re-asserted
 * over a few frames rather than guessing the exact commit timing.
 */
function ReorderButtons({
	form,
	name,
	index,
	count,
	label,
}: {
	form: MenuFormMetadata
	name: string
	index: number
	count: number
	label: string
}) {
	const upLabel = `Move ${label} up`
	const downLabel = `Move ${label} down`
	const refocus = (preferred: string, twin: string) => {
		const find = (ariaLabel: string) =>
			Array.from(
				document.getElementById(form.id)?.querySelectorAll('button') ?? [],
			).find((b) => b.getAttribute('aria-label') === ariaLabel && !b.disabled)
		let attempts = 0
		const tick = () => {
			;(find(preferred) ?? find(twin))?.focus()
			if (++attempts < 4) requestAnimationFrame(tick)
		}
		requestAnimationFrame(tick)
	}
	return (
		<>
			<Button
				variant="ghost"
				size="icon"
				{...form.reorder.getButtonProps({ name, from: index, to: index - 1 })}
				disabled={index === 0}
				aria-label={upLabel}
				onClick={() => refocus(upLabel, downLabel)}
			>
				<Icon name="arrow-up" size="sm" />
			</Button>
			<Button
				variant="ghost"
				size="icon"
				{...form.reorder.getButtonProps({ name, from: index, to: index + 1 })}
				disabled={index === count - 1}
				aria-label={downLabel}
				onClick={() => refocus(downLabel, upLabel)}
			>
				<Icon name="arrow-down" size="sm" />
			</Button>
		</>
	)
}

/** Reads the builder's live values into the plain shape `form.update` takes. */
function readSections(sectionList: MenuSectionMetadata[]) {
	return sectionList.map((sectionMeta) => {
		const section = sectionMeta.getFieldset()
		return {
			id: section.id.value ?? '',
			name: section.name.value ?? '',
			items: section.items.getFieldList().map((itemMeta) => {
				const item = itemMeta.getFieldset()
				return {
					id: item.id.value ?? '',
					kind: item.kind.value ?? 'recipe',
					recipeId: item.recipeId.value ?? '',
					scaleMultiplier: item.scaleMultiplier.value ?? '',
					note: item.note.value ?? '',
					text: item.text.value ?? '',
					shoppingLines: item.shoppingLines.getFieldList().map((lineMeta) => {
						const line = lineMeta.getFieldset()
						return {
							name: line.name.value ?? '',
							quantity: line.quantity.value ?? '',
							unit: line.unit.value ?? '',
						}
					}),
				}
			}),
		}
	})
}

function MenuSectionsBuilder({
	form,
	fields,
	builder,
	newRowId,
}: {
	form: MenuFormMetadata
	fields: MenuFormFields
	builder: NonNullable<MenuFormProps['builder']>
	newRowId: () => string
}) {
	const sectionList = fields.sections.getFieldList()
	// Stored Recipe cards by id, for the frozen title of a missing card.
	const itemsById = new Map(
		builder.sections
			.flatMap((s) => s.items)
			.filter((item): item is MenuBuilderRecipeItem => item.kind === 'recipe')
			.map((item) => [item.id, item]),
	)
	const recipesById = new Map(builder.recipes.map((r) => [r.id, r]))

	// How each section reads in move controls and menus right now. A blank
	// name is the headingless unnamed section.
	const sectionLabels = sectionList.map((sectionMeta) => {
		const section = sectionMeta.getFieldset()
		return section.name.value?.trim() || 'Unnamed section'
	})

	function moveItemToSection(
		fromSection: number,
		itemIndex: number,
		toSection: number,
	) {
		const sections = readSections(sectionList)
		const [moved] = sections[fromSection]!.items.splice(itemIndex, 1)
		if (!moved) return
		sections[toSection]!.items.push(moved)
		form.update({ name: fields.sections.name, value: sections })
	}

	function removeSection(sectionIndex: number) {
		const sections = readSections(sectionList)
		const [removed] = sections.splice(sectionIndex, 1)
		if (!removed) return
		// Removing a section removes its heading, never its food: items land in
		// the headingless section, created in place when every survivor is named.
		if (removed.items.length > 0) {
			const unnamed = sections.find((s) => !s.name.trim())
			if (unnamed) unnamed.items.push(...removed.items)
			else {
				sections.splice(sectionIndex, 0, {
					id: newRowId(),
					name: '',
					items: removed.items,
				})
			}
		}
		// Cards need somewhere to live, so an emptied menu keeps one blank section.
		if (sections.length === 0) {
			sections.push({ id: newRowId(), name: '', items: [] })
		}
		form.update({ name: fields.sections.name, value: sections })
	}

	return (
		// A fieldset is never narrower than its longest word unless told so.
		// On a phone the heading starts a new part of the form, with more
		// room above it than under it.
		<fieldset className="phone:mt-8 min-w-0 pt-2">
			<legend className={recipesHeadingClass}>Recipes</legend>
			<ErrorList
				errors={fields.sections.errors}
				id={fields.sections.errorId}
				focusable
			/>
			<ul className="mt-3 space-y-6">
				{sectionList.map((sectionMeta, sectionIndex) => (
					<MenuSectionCard
						key={sectionMeta.key}
						form={form}
						fields={fields}
						sectionMeta={sectionMeta}
						sectionIndex={sectionIndex}
						sectionCount={sectionList.length}
						sectionLabels={sectionLabels}
						itemsById={itemsById}
						recipesById={recipesById}
						recipes={builder.recipes}
						onMoveItem={moveItemToSection}
						onRemoveSection={removeSection}
						newRowId={newRowId}
					/>
				))}
			</ul>
			<div className="mt-4">
				<Button
					type="button"
					variant="outline"
					onClick={() =>
						form.insert({
							name: fields.sections.name,
							// A new card or section gets its id now, and Save posts it,
							// so a Save that reaches the server twice adds it once.
							defaultValue: { id: newRowId(), name: '', items: [] },
						})
					}
				>
					<Icon name="plus" size="sm" />
					Add section
				</Button>
			</div>
		</fieldset>
	)
}

function MenuSectionCard({
	form,
	fields,
	sectionMeta,
	sectionIndex,
	sectionCount,
	sectionLabels,
	itemsById,
	recipesById,
	recipes,
	onMoveItem,
	onRemoveSection,
	newRowId,
}: {
	form: MenuFormMetadata
	fields: MenuFormFields
	sectionMeta: MenuSectionMetadata
	sectionIndex: number
	sectionCount: number
	sectionLabels: string[]
	itemsById: Map<string, MenuBuilderRecipeItem>
	recipesById: Map<string, RecipePickerRecipe>
	recipes: RecipePickerRecipe[]
	onMoveItem: (
		fromSection: number,
		itemIndex: number,
		toSection: number,
	) => void
	onRemoveSection: (sectionIndex: number) => void
	newRowId: () => string
}) {
	const section = sectionMeta.getFieldset()
	const itemList = section.items.getFieldList()
	const label = sectionLabels[sectionIndex]!
	const solo = sectionCount === 1
	// A blank name marks the headingless home for loose cards. Deleting it
	// would delete food (or, solo, do nothing), so the trash waits until the
	// section is named or emptied.
	const headinglessHome =
		!section.name.value?.trim() && (itemList.length > 0 || solo)

	const { key: idKey, ...idProps } = getInputProps(section.id, {
		type: 'hidden',
	})
	const { key: nameKey, ...nameProps } = getInputProps(section.name, {
		type: 'text',
	})

	return (
		// Multi-section Menus separate sections with hairlines instead of
		// nested bordered or tinted cards.
		<li
			className={
				solo || sectionIndex === 0
					? undefined
					: 'border-border/50 border-t pt-5'
			}
		>
			<input key={idKey} {...idProps} />
			{!solo ? (
				<div className="mb-1.5 flex items-center justify-between gap-2">
					<span className="text-muted-foreground text-label font-semibold">
						Section {sectionIndex + 1}
					</span>
					<div className="flex items-center">
						<ReorderButtons
							form={form}
							name={fields.sections.name}
							index={sectionIndex}
							count={sectionCount}
							label={label}
						/>
						{headinglessHome ? null : (
							<Button
								type="button"
								variant="ghost"
								size="icon"
								onClick={() => onRemoveSection(sectionIndex)}
								aria-label={`Remove ${label}, keeping its Recipes and notes`}
							>
								<Icon name="trash" size="sm" />
							</Button>
						)}
					</div>
				</div>
			) : null}
			<div className="mb-2 flex items-start gap-1">
				<div className="min-w-0 flex-1">
					<Input
						key={nameKey}
						{...nameProps}
						placeholder="Section name (optional), like Dessert"
						aria-label="Section name"
					/>
					<ErrorList errors={section.name.errors} id={section.name.errorId} />
				</div>
				{solo && !headinglessHome ? (
					<Button
						type="button"
						variant="ghost"
						size="icon"
						onClick={() => onRemoveSection(sectionIndex)}
						aria-label={`Remove ${label}, keeping its Recipes and notes`}
					>
						<Icon name="trash" size="sm" />
					</Button>
				) : null}
			</div>
			{itemList.length === 0 ? (
				<p className="text-muted-foreground text-label py-6 text-center">
					{solo ? 'Nothing on this Menu yet.' : 'Nothing in this section yet.'}
				</p>
			) : (
				<ul className="divide-border/40 divide-y">
					{itemList.map((itemMeta, index) =>
						itemMeta.getFieldset().kind.value === 'note' ? (
							<MenuNoteRow
								key={itemMeta.key}
								form={form}
								itemsName={section.items.name}
								itemMeta={itemMeta}
								index={index}
								itemCount={itemList.length}
								sectionIndex={sectionIndex}
								sectionLabels={sectionLabels}
								onMoveToSection={(toSection) =>
									onMoveItem(sectionIndex, index, toSection)
								}
							/>
						) : (
							<MenuItemRow
								key={itemMeta.key}
								form={form}
								itemsName={section.items.name}
								itemMeta={itemMeta}
								index={index}
								itemCount={itemList.length}
								sectionIndex={sectionIndex}
								sectionLabels={sectionLabels}
								itemsById={itemsById}
								recipesById={recipesById}
								recipes={recipes}
								onMoveToSection={(toSection) =>
									onMoveItem(sectionIndex, index, toSection)
								}
							/>
						),
					)}
				</ul>
			)}
			<div className="mt-3 flex flex-wrap items-center gap-2">
				<RecipePicker
					recipes={recipes}
					triggerClassName={phoneAddButtonClass}
					onPick={(recipe) => {
						form.insert({
							name: section.items.name,
							defaultValue: {
								id: newRowId(),
								kind: 'recipe',
								recipeId: recipe.id,
								scaleMultiplier: '1',
								note: '',
							},
						})
					}}
				/>
				{/* Note cards hold drinks, shared prep and serving reminders, so
				    none of those needs a feature of its own. */}
				<Button
					type="button"
					variant="outline"
					className={phoneAddButtonClass}
					onClick={() =>
						form.insert({
							name: section.items.name,
							defaultValue: {
								id: newRowId(),
								kind: 'note',
								text: '',
								shoppingLines: [],
							},
						})
					}
				>
					<Icon name="pencil-2" size="sm" />
					Add note
				</Button>
			</div>
		</li>
	)
}

function MenuItemRow({
	form,
	itemsName,
	itemMeta,
	index,
	itemCount,
	sectionIndex,
	sectionLabels,
	itemsById,
	recipesById,
	recipes,
	onMoveToSection,
}: {
	form: MenuFormMetadata
	itemsName: string
	itemMeta: FieldMetadata<MenuItemInput>
	index: number
	itemCount: number
	sectionIndex: number
	sectionLabels: string[]
	itemsById: Map<string, MenuBuilderRecipeItem>
	recipesById: Map<string, RecipePickerRecipe>
	recipes: RecipePickerRecipe[]
	onMoveToSection: (toSection: number) => void
}) {
	const item = itemMeta.getFieldset()
	const recipeId = item.recipeId.value
	const stored = item.id.value ? itemsById.get(item.id.value) : undefined
	const recipe = recipeId ? recipesById.get(recipeId) : undefined
	const recipeYield = recipe ? getTypedYield(recipe) : null
	// A card is missing when its reference doesn't resolve to a household
	// Recipe (deleted, or moved away). The frozen title keeps it identifiable.
	const missing = !recipe
	const title = recipe?.title ?? stored?.recipeTitle ?? 'Recipe'

	const { key: idKey, ...idProps } = getInputProps(item.id, { type: 'hidden' })
	const { key: kindKey, ...kindProps } = getInputProps(item.kind, {
		type: 'hidden',
	})
	const { key: recipeIdKey, ...recipeIdProps } = getInputProps(item.recipeId, {
		type: 'hidden',
	})
	const { key: multiplierKey, ...multiplierProps } = getInputProps(
		item.scaleMultiplier,
		{ type: 'text' },
	)
	const parsedMultiplier = ScaleMultiplierSchema.safeParse(
		item.scaleMultiplier.value ?? '',
	)
	const derivedTarget = parsedMultiplier.success
		? scaleMultiplierToTargetYield(parsedMultiplier.data, recipeYield)
		: null
	const targetYieldLabel =
		parsedMultiplier.success && recipeYield && derivedTarget != null
			? scaledYieldLabel(
					recipeYield.label,
					derivedTarget,
					parsedMultiplier.data,
				)
			: null
	const { key: noteKey, ...noteProps } = getInputProps(item.note, {
		type: 'text',
	})
	const hasNote = Boolean(item.note.value?.trim() || item.note.errors?.length)
	const [noteOpen, setNoteOpen] = useState(hasNote)
	const showNote = noteOpen || hasNote
	const noteInputRef = useRef<HTMLInputElement>(null)

	return (
		<li className="py-3.5 first:pt-2 last:pb-1">
			<input key={idKey} {...idProps} />
			<input key={kindKey} {...kindProps} />
			<input key={recipeIdKey} {...recipeIdProps} />
			{/* On a phone the name has the row beside the 36px thumb and its
			    gap to itself, and the scale field and menu wrap under it at
			    the right. */}
			<div className="phone:flex-wrap flex items-start gap-3">
				{missing ? (
					<span className="bg-muted/70 flex size-9 shrink-0 items-center justify-center rounded-md">
						<Icon
							name="question-mark-circled"
							className="text-muted-foreground size-4"
						/>
					</span>
				) : (
					<RecipeThumb title={title} image={recipe?.image ?? null} />
				)}
				<div className="phone:basis-[calc(100%-3rem)] min-w-0 flex-1">
					<p className="text-item-name line-clamp-2 min-w-0 font-medium break-words">
						{title}
					</p>
					{missing ? (
						<p className="text-foreground-destructive text-label mt-0.5">
							This Recipe isn’t in your Recipes any more
						</p>
					) : null}
				</div>
				<label className="phone:ml-auto flex shrink-0 items-center gap-1">
					<span className="sr-only">Scale multiplier for {title}</span>
					<Input
						key={multiplierKey}
						{...multiplierProps}
						inputMode="decimal"
						enterKeyHint="done"
						className="w-16 text-center tabular-nums"
					/>
					<span aria-hidden="true" className="text-muted-foreground text-base">
						×
					</span>
				</label>
				<MenuRowActionsMenu
					form={form}
					itemsName={itemsName}
					rowId={item.id.value ?? ''}
					index={index}
					itemCount={itemCount}
					label={title}
					sectionIndex={sectionIndex}
					sectionLabels={sectionLabels}
					onMoveToSection={onMoveToSection}
				/>
			</div>
			{recipeYield && derivedTarget != null ? (
				<p className="text-muted-foreground text-label mt-1 text-right break-words">
					Makes {formatTargetYieldAmount(derivedTarget)} {targetYieldLabel}
				</p>
			) : null}
			{missing ? (
				<div className="mt-2 flex items-center gap-2">
					<RecipePicker
						recipes={recipes}
						triggerClassName={phoneAddButtonClass}
						label="Replace Recipe"
						onPick={(replacement) => {
							form.update({
								name: item.recipeId.name,
								value: replacement.id,
							})
							form.update({
								name: item.scaleMultiplier.name,
								value: '1',
							})
						}}
					/>
				</div>
			) : null}
			{showNote ? (
				<Input
					ref={noteInputRef}
					key={noteKey}
					{...noteProps}
					placeholder="Note (optional), like serve at room temperature"
					aria-label={`Note for ${title}`}
					className="mt-2"
				/>
			) : (
				<button
					type="button"
					onClick={() => {
						setNoteOpen(true)
						requestAnimationFrame(() => noteInputRef.current?.focus())
					}}
					className="text-muted-foreground hover:text-foreground text-label relative mt-1.5 flex min-h-9 items-center gap-1 rounded-md px-1 font-medium transition-colors before:absolute before:inset-x-0 before:-top-1 before:-bottom-1 before:content-['']"
				>
					<Icon name="plus" size="xs" />
					Note
				</button>
			)}
			{/* Separate lists so each input's aria-describedby resolves */}
			<ErrorList errors={itemMeta.errors} id={itemMeta.errorId} focusable />
			<ErrorList
				errors={item.recipeId.errors}
				id={item.recipeId.errorId}
				focusable
			/>
			<ErrorList
				errors={item.scaleMultiplier.errors}
				id={item.scaleMultiplier.errorId}
			/>
			<ErrorList errors={item.note.errors} id={item.note.errorId} />
		</li>
	)
}

/** Trailing row actions menu for Menu Recipe and note rows. */
function MenuRowActionsMenu({
	form,
	itemsName,
	rowId,
	index,
	itemCount,
	label,
	sectionIndex,
	sectionLabels,
	onMoveToSection,
}: {
	form: MenuFormMetadata
	itemsName: string
	rowId: string
	index: number
	itemCount: number
	label: string
	sectionIndex: number
	sectionLabels: string[]
	onMoveToSection: (toSection: number) => void
}) {
	const movingFocusRef = useRef(false)
	const refocusTrigger = (targetRowId: string = rowId) => {
		if (!targetRowId) return
		let attempts = 0
		const tick = () => {
			const target = Array.from(
				document
					.getElementById(form.id)
					?.querySelectorAll<HTMLButtonElement>('[data-menu-row-actions]') ??
					[],
			).find((el) => el.getAttribute('data-menu-row-actions') === targetRowId)
			if (target) {
				target.focus()
				return
			}
			if (++attempts < 4) requestAnimationFrame(tick)
		}
		requestAnimationFrame(tick)
	}
	const focusAfterRemove = () => {
		const triggers = Array.from(
			document
				.getElementById(form.id)
				?.querySelectorAll<HTMLButtonElement>('[data-menu-row-actions]') ?? [],
		)
		const currentPos = triggers.findIndex(
			(el) => el.getAttribute('data-menu-row-actions') === rowId,
		)
		const neighbor =
			triggers[currentPos + 1]?.getAttribute('data-menu-row-actions') ??
			triggers[currentPos - 1]?.getAttribute('data-menu-row-actions') ??
			''
		if (neighbor) {
			refocusTrigger(neighbor)
			return
		}
		requestAnimationFrame(() => {
			const fallback = Array.from(
				document.getElementById(form.id)?.querySelectorAll('button') ?? [],
			).find((btn) => btn.textContent?.trim() === 'Add Recipe')
			fallback?.focus()
		})
	}
	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button
					type="button"
					variant="ghost"
					size="icon"
					data-menu-row-actions={rowId}
					className="shrink-0"
					aria-label={`${label} actions`}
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
					disabled={index === 0}
					className="text-item-name phone:min-h-11"
					onSelect={() => {
						movingFocusRef.current = true
						form.reorder({ name: itemsName, from: index, to: index - 1 })
						refocusTrigger()
					}}
				>
					Move up
				</DropdownMenuItem>
				<DropdownMenuItem
					disabled={index === itemCount - 1}
					className="text-item-name phone:min-h-11"
					onSelect={() => {
						movingFocusRef.current = true
						form.reorder({ name: itemsName, from: index, to: index + 1 })
						refocusTrigger()
					}}
				>
					Move down
				</DropdownMenuItem>
				{sectionLabels.length > 1 ? (
					<>
						<DropdownMenuSeparator />
						<DropdownMenuLabel className="text-muted-foreground text-label font-semibold">
							Move to…
						</DropdownMenuLabel>
						{sectionLabels.map((sectionLabel, target) =>
							target === sectionIndex ? null : (
								<DropdownMenuItem
									key={target}
									className="text-item-name phone:min-h-11"
									onSelect={() => {
										movingFocusRef.current = true
										onMoveToSection(target)
										refocusTrigger()
									}}
								>
									{sectionLabel}
								</DropdownMenuItem>
							),
						)}
					</>
				) : null}
				<DropdownMenuSeparator />
				<DropdownMenuItem
					variant="destructive"
					className="text-item-name phone:min-h-11"
					onSelect={() => {
						movingFocusRef.current = true
						focusAfterRemove()
						form.remove({ name: itemsName, index })
					}}
				>
					Remove
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	)
}

/**
 * How a note card reads in reorder/remove/move controls: named by its own
 * text so labels stay tellable-apart when a section holds several notes.
 */
function noteCardLabel(text: string | undefined) {
	const trimmed = text?.trim() ?? ''
	if (!trimmed) return 'note'
	return trimmed.length > 40
		? `note “${trimmed.slice(0, 40)}…”`
		: `note “${trimmed}”`
}

function MenuNoteRow({
	form,
	itemsName,
	itemMeta,
	index,
	itemCount,
	sectionIndex,
	sectionLabels,
	onMoveToSection,
}: {
	form: MenuFormMetadata
	itemsName: string
	itemMeta: FieldMetadata<MenuItemInput>
	index: number
	itemCount: number
	sectionIndex: number
	sectionLabels: string[]
	onMoveToSection: (toSection: number) => void
}) {
	const item = itemMeta.getFieldset()
	const label = noteCardLabel(item.text.value)
	const lineList = item.shoppingLines.getFieldList()

	const { key: idKey, ...idProps } = getInputProps(item.id, { type: 'hidden' })
	const { key: kindKey, ...kindProps } = getInputProps(item.kind, {
		type: 'hidden',
	})
	const { key: textKey, ...textProps } = getTextareaProps(item.text)

	return (
		<li className="py-3.5 first:pt-2 last:pb-1">
			<input key={idKey} {...idProps} />
			<input key={kindKey} {...kindProps} />
			<div className="flex items-start gap-2">
				<div className="min-w-0 flex-1">
					<Textarea
						key={textKey}
						{...textProps}
						rows={2}
						placeholder="e.g. Lemonade with mint, mixed just before serving"
						aria-label="Note text"
					/>
					<ErrorList errors={item.text.errors} id={item.text.errorId} />
				</div>
				<MenuRowActionsMenu
					form={form}
					itemsName={itemsName}
					rowId={item.id.value ?? ''}
					index={index}
					itemCount={itemCount}
					label={label}
					sectionIndex={sectionIndex}
					sectionLabels={sectionLabels}
					onMoveToSection={onMoveToSection}
				/>
			</div>
			{lineList.length > 0 ? (
				<ul className="mt-2 space-y-2">
					{lineList.map((lineMeta, lineIndex) => (
						<ShoppingLineRow
							key={lineMeta.key}
							form={form}
							linesName={item.shoppingLines.name}
							lineMeta={lineMeta}
							lineIndex={lineIndex}
						/>
					))}
				</ul>
			) : null}
			<div className="mt-2">
				{/* Ordinary Shopping lines, so supporting purchases travel with the
				    Menu: a required name, and an optional quantity and unit. */}
				<Button
					type="button"
					variant="ghost"
					size="sm"
					className={cn('text-muted-foreground', buttonLabelClass)}
					onClick={() =>
						form.insert({
							name: item.shoppingLines.name,
							defaultValue: { name: '', quantity: '', unit: '' },
						})
					}
				>
					<Icon name="cart" size="sm" />
					Add shopping line
				</Button>
			</div>
			<ErrorList errors={itemMeta.errors} id={itemMeta.errorId} focusable />
			<ErrorList
				errors={item.shoppingLines.errors}
				id={item.shoppingLines.errorId}
				focusable
			/>
		</li>
	)
}

function ShoppingLineRow({
	form,
	linesName,
	lineMeta,
	lineIndex,
}: {
	form: MenuFormMetadata
	linesName: string
	lineMeta: FieldMetadata<MenuShoppingLineInput>
	lineIndex: number
}) {
	const line = lineMeta.getFieldset()
	const { key: nameKey, ...nameProps } = getInputProps(line.name, {
		type: 'text',
	})
	const { key: quantityKey, ...quantityProps } = getInputProps(line.quantity, {
		type: 'text',
	})
	const { key: unitKey, ...unitProps } = getInputProps(line.unit, {
		type: 'text',
	})

	return (
		<li>
			<div className="phone:flex-col wide:flex-row wide:items-start flex items-stretch gap-2">
				<Input
					key={nameKey}
					{...nameProps}
					placeholder="e.g. mint"
					aria-label={`Shopping line ${lineIndex + 1} name`}
					className="min-w-0 flex-1"
				/>
				<div className="flex shrink-0 items-center gap-2">
					<Input
						key={quantityKey}
						{...quantityProps}
						placeholder="Qty"
						enterKeyHint="done"
						aria-label={`Shopping line ${lineIndex + 1} quantity`}
						className="phone:flex-1 w-14"
					/>
					<Input
						key={unitKey}
						{...unitProps}
						placeholder="Unit"
						aria-label={`Shopping line ${lineIndex + 1} unit`}
						className="phone:flex-1 w-16"
					/>
					<Button
						variant="ghost"
						size="icon"
						className="shrink-0"
						{...form.remove.getButtonProps({
							name: linesName,
							index: lineIndex,
						})}
						aria-label={`Remove shopping line ${lineIndex + 1}`}
					>
						<Icon name="cross-1" size="sm" />
					</Button>
				</div>
			</div>
			{/* Separate lists so each input's aria-describedby resolves */}
			<ErrorList errors={line.name.errors} id={line.name.errorId} />
			<ErrorList errors={line.quantity.errors} id={line.quantity.errorId} />
			<ErrorList errors={line.unit.errors} id={line.unit.errorId} />
		</li>
	)
}
