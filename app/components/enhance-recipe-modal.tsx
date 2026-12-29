import { useState } from 'react'
import { useFetcher } from 'react-router'
import { toast } from 'sonner'
import { useFetcherSettled } from '#app/hooks/use-fetcher-settled.ts'
import { formatDuration } from '#app/utils/format-duration.ts'
import { type EnhanceableFields } from '#app/utils/recipe-enhance-llm.server.ts'
import { BottomSheet } from './ui/bottom-sheet.tsx'
import { Button } from './ui/button.tsx'
import { Icon } from './ui/icon.tsx'

type RecipeData = {
	id: string
	description: string | null
	activeTime: number | null
	totalTime: number | null
}

/** Per-Recipe suggestion fetcher so Recipe A's result never shows on Recipe B. */
export function useEnhanceFetcher(recipeId?: string) {
	return useFetcher<{
		error: string | null
		suggestions: EnhanceableFields | null
	}>({ key: recipeId ? `enhance-recipe:${recipeId}` : 'enhance-recipe' })
}

/**
 * AI suggestions for a Recipe's description and times. A bottom sheet over
 * the tab bar on a phone, a centered dialog from `sm` up.
 */
export function EnhanceRecipeModal({
	open,
	recipe,
	suggestions,
	onClose,
}: {
	open: boolean
	recipe: RecipeData
	suggestions: EnhanceableFields | null | undefined
	onClose: () => void
}) {
	const allFieldsExist =
		Boolean(recipe.description?.trim()) &&
		recipe.activeTime != null &&
		recipe.totalTime != null
	const activeSuggestions =
		suggestions ??
		(allFieldsExist
			? { description: null, activeTime: null, totalTime: null }
			: null)
	return (
		<BottomSheet
			open={open && activeSuggestions != null}
			onClose={onClose}
			labelledBy="enhance-title"
			title="Fill in times & description"
		>
			{activeSuggestions ? (
				<EnhanceSuggestions
					key={recipe.id}
					recipe={recipe}
					suggestions={activeSuggestions}
					onClose={onClose}
				/>
			) : null}
		</BottomSheet>
	)
}

function EnhanceSuggestions({
	recipe: currentRecipe,
	suggestions: incomingSuggestions,
	onClose,
}: {
	recipe: RecipeData
	suggestions: EnhanceableFields
	onClose: () => void
}) {
	// The Recipe as it was when the suggestions opened. Applying them
	// revalidates the Recipe while the sheet leaves, and the review would
	// otherwise turn into "looks complete" on its way out.
	const [recipe] = useState(currentRecipe)
	const [suggestions] = useState(() =>
		Boolean(currentRecipe.description?.trim()) &&
		currentRecipe.activeTime != null &&
		currentRecipe.totalTime != null
			? { description: null, activeTime: null, totalTime: null }
			: incomingSuggestions,
	)
	const fetcher = useFetcher({ key: `apply-enhancement:${recipe.id}` })

	// Determine which fields have actual changes
	const hasDescriptionChange =
		suggestions.description !== null &&
		suggestions.description !== recipe.description
	const hasActiveTimeChange =
		suggestions.activeTime !== null &&
		suggestions.activeTime !== recipe.activeTime
	const hasTotalTimeChange =
		suggestions.totalTime !== null && suggestions.totalTime !== recipe.totalTime
	const hasAnyChange =
		hasDescriptionChange || hasActiveTimeChange || hasTotalTimeChange

	// Checkbox state: missing fields pre-checked, existing fields unchecked
	const [checked, setChecked] = useState(() => ({
		description: hasDescriptionChange && !recipe.description,
		activeTime: hasActiveTimeChange && recipe.activeTime == null,
		totalTime: hasTotalTimeChange && recipe.totalTime == null,
	}))

	// Close after a successful apply. The fetcher is keyed, so it can mount
	// holding an earlier apply's answer, and useFetcherSettled ignores that.
	useFetcherSettled(fetcher, (data) => {
		if (data) {
			const result = data as {
				success?: boolean
				error?: string
			}
			if (result.success) {
				toast.success('Suggestions applied')
				onClose()
			} else if (result.error) {
				toast.error(result.error)
			}
		}
	})

	function handleApply() {
		const formData = new FormData()
		formData.set('intent', 'applyEnhancement')

		if (checked.description && suggestions.description) {
			formData.set('enhance_description', suggestions.description)
		}
		if (checked.activeTime && suggestions.activeTime) {
			formData.set('enhance_activeTime', String(suggestions.activeTime))
		}
		if (checked.totalTime && suggestions.totalTime) {
			formData.set('enhance_totalTime', String(suggestions.totalTime))
		}

		void fetcher.submit(formData, {
			method: 'POST',
			action: `/recipes/${recipe.id}`,
		})
	}

	function toggleField(field: keyof typeof checked) {
		setChecked((selected) => ({ ...selected, [field]: !selected[field] }))
	}

	const hasAnySelected =
		checked.description || checked.activeTime || checked.totalTime
	const selectedActiveTime = checked.activeTime
		? suggestions.activeTime
		: recipe.activeTime
	const selectedTotalTime = checked.totalTime
		? suggestions.totalTime
		: recipe.totalTime
	const hasInvalidTimeSelection =
		(checked.activeTime || checked.totalTime) &&
		selectedActiveTime != null &&
		selectedTotalTime != null &&
		selectedTotalTime < selectedActiveTime

	return (
		<>
			{hasAnyChange ? (
				<>
					<p className="text-muted-foreground mb-4 text-sm">
						Pick the suggestions to keep.
					</p>

					<div className="space-y-3">
						{hasDescriptionChange && (
							<FieldRow
								label="Description"
								current={recipe.description || '—'}
								suggested={suggestions.description!}
								checked={checked.description}
								onToggle={() => toggleField('description')}
							/>
						)}

						{hasActiveTimeChange && (
							<FieldRow
								label="Active time"
								current={formatMinutes(recipe.activeTime)}
								suggested={formatMinutes(suggestions.activeTime)}
								checked={checked.activeTime}
								onToggle={() => toggleField('activeTime')}
							/>
						)}

						{hasTotalTimeChange && (
							<FieldRow
								label="Total time"
								current={formatMinutes(recipe.totalTime)}
								suggested={formatMinutes(suggestions.totalTime)}
								checked={checked.totalTime}
								onToggle={() => toggleField('totalTime')}
							/>
						)}
					</div>

					{hasInvalidTimeSelection && (
						<p
							className="text-foreground-destructive mt-3 text-sm"
							role="alert"
						>
							Total time can’t be shorter than active time. Untick one of them.
						</p>
					)}

					<div className="mt-5">
						<Button
							onClick={handleApply}
							disabled={
								!hasAnySelected ||
								hasInvalidTimeSelection ||
								fetcher.state !== 'idle'
							}
							className="w-full gap-2"
						>
							{fetcher.state !== 'idle' ? (
								<>
									<Icon name="update" className="size-4 animate-spin" />
									Applying…
								</>
							) : (
								'Apply selected'
							)}
						</Button>
					</div>
				</>
			) : (
				<>
					<p className="text-muted-foreground mb-5 text-sm">
						Nothing to suggest. This Recipe already has a description and times.
					</p>
					<Button variant="outline" onClick={onClose} className="w-full">
						Done
					</Button>
				</>
			)}
		</>
	)
}

function formatMinutes(minutes: number | null): string {
	return minutes == null ? '—' : formatDuration(minutes)
}

function FieldRow({
	label,
	current,
	suggested,
	checked,
	onToggle,
}: {
	label: string
	current: string
	suggested: string
	checked: boolean
	onToggle: () => void
}) {
	return (
		<label className="flex cursor-pointer items-start gap-3 rounded-lg border p-3">
			<input
				type="checkbox"
				checked={checked}
				onChange={onToggle}
				className="accent-primary border-control-edge mt-1 size-4 shrink-0 rounded"
			/>
			<div className="min-w-0 flex-1 space-y-1">
				<p className="text-label font-semibold">{label}</p>
				<p className="text-muted-foreground text-base">
					<span className="text-label font-semibold">Current:</span> {current}
				</p>
				<p className="text-primary text-base">
					<span className="text-label font-semibold">Suggested:</span>{' '}
					{suggested}
				</p>
			</div>
		</label>
	)
}
