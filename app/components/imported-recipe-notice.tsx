import { useEffect } from 'react'
import { Form, useNavigation } from 'react-router'
import {
	type ImportedFrom,
	type ShortenedPart,
} from '#app/utils/import-recipe-types.ts'
import { haptic } from '#app/utils/shell-bridge.ts'
import { Button } from './ui/button.tsx'
import { Icon } from './ui/icon.tsx'
import { StatusButton } from './ui/status-button.tsx'
import { PushLink } from './push-link.tsx'

const shortenedLabels: Record<ShortenedPart, string> = {
	title: 'the title',
	description: 'the description',
	notes: 'the notes',
	ingredients: 'some ingredients',
	instructions: 'some instructions',
	yield: 'what it makes',
}

function listed(items: string[]) {
	if (items.length <= 1) return items.join('')
	return `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`
}

function fromLabel(from: ImportedFrom, sourceUrl: string | null) {
	if (from === 'images') return 'From your screenshots'
	if (from === 'text') return 'From your text'
	try {
		return `From ${new URL(sourceUrl ?? '').hostname.replace(/^www\./, '')}`
	} catch {
		return 'From a link'
	}
}

/**
 * The first thing a just-imported Recipe says: whether AI read it or what the
 * import could not find or had to shorten, and the quick actions [Edit] [Undo].
 */
export function ImportedRecipeNotice({
	recipeId,
	from,
	usedAi = false,
	sourceUrl,
	shortened,
	missingIngredients,
	missingInstructions,
	sameTitle,
	onDismiss,
}: {
	recipeId: string
	from: ImportedFrom
	usedAi?: boolean
	sourceUrl: string | null
	shortened: ShortenedPart[]
	missingIngredients: boolean
	missingInstructions: boolean
	sameTitle: { id: string; title: string } | null
	onDismiss: () => void
}) {
	const navigation = useNavigation()
	const undoing =
		navigation.formAction === `/recipes/${recipeId}/edit` &&
		navigation.formData?.get('undo') === 'import'
	const missing =
		missingIngredients && missingInstructions
			? 'the ingredients or instructions'
			: missingIngredients
				? 'the ingredients'
				: missingInstructions
					? 'the instructions'
					: null
	const needsEdit = Boolean(missing) || shortened.length > 0
	const heading = usedAi
		? 'Imported with AI — give it a quick check'
		: 'Saved to your Recipes'

	useEffect(() => {
		haptic('success')
	}, [recipeId])

	return (
		<section
			aria-labelledby="imported-recipe-notice"
			className="bg-muted/40 mb-5 rounded-lg p-4 print:hidden"
		>
			<div className="flex items-start gap-3">
				<Icon
					name={usedAi ? 'sparkles' : 'check'}
					className="text-primary mt-0.5 size-5 shrink-0 self-start"
				/>
				<div className="min-w-0 flex-1 space-y-1" role="status">
					<h2 id="imported-recipe-notice" className="font-medium">
						{heading}
					</h2>
					<p className="text-muted-foreground text-label">
						{fromLabel(from, sourceUrl)}
					</p>
					{missing ? (
						<p className="text-base">
							We couldn’t find {missing}. Add them with Edit.
						</p>
					) : null}
					{shortened.length ? (
						<p className="text-base">
							We shortened{' '}
							{listed(shortened.map((part) => shortenedLabels[part]))} to fit.
						</p>
					) : null}
					{sameTitle ? (
						<p className="text-base">
							Another Recipe has this title.{' '}
							<PushLink
								to={`/recipes/${sameTitle.id}`}
								className="text-primary underline underline-offset-4"
							>
								Open it
							</PushLink>
						</p>
					) : null}
				</div>
				<Button
					type="button"
					variant="ghost"
					size="icon"
					className="-mt-2 -mr-2 shrink-0"
					onClick={onDismiss}
				>
					<Icon name="cross-1" className="size-4" />
					<span className="sr-only">Dismiss</span>
				</Button>
			</div>
			<div className="mt-3 flex flex-wrap items-center gap-3 pl-8">
				<Button
					asChild
					size="sm"
					variant={needsEdit ? 'default' : 'outline'}
					className="text-base"
				>
					<PushLink to={`/recipes/${recipeId}/edit`}>Edit</PushLink>
				</Button>
				{/* Replaces this Recipe in history, so Back cannot return to it. */}
				<Form
					method="POST"
					action={`/recipes/${recipeId}/edit`}
					replace
					id="undo-import"
					className="ml-auto"
				>
					<input type="hidden" name="intent" value="delete" />
					<input type="hidden" name="undo" value="import" />
					<StatusButton
						type="submit"
						size="sm"
						variant="ghost"
						className="text-base"
						status={undoing ? 'pending' : 'idle'}
						disabled={undoing}
					>
						Undo
					</StatusButton>
				</Form>
			</div>
		</section>
	)
}
