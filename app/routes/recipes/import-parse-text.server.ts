import {
	importFailure,
	saveImportedRecipe,
} from '#app/utils/import-recipe-save.server.ts'
import { type ExtractedRecipe } from '#app/utils/import-recipe-types.ts'
import { parseRecipeText } from '#app/utils/recipe-text-parser.ts'
import { MAX_RAW_TEXT_LENGTH } from '#app/utils/recipe-validation.ts'

/** Normalize CRLF/CR line endings before checking length caps or storing. */
export function normalizeRawText(value: string): string {
	return value.replace(/\r\n?/g, '\n')
}

/**
 * The `parse-text` intent: read the Recipe from pasted text without AI and
 * save it, even with its ingredients or its steps missing. Text with neither
 * saves nothing (see saveImportedRecipe): the parser reads nearly any first
 * line as a title.
 */
export async function importFromText(
	formData: FormData,
	user: { userId: string; householdId: string; toTry?: boolean },
	intentKey: 'parse-text' | 'import-text' = 'parse-text',
) {
	const rawText = normalizeRawText((formData.get('rawText') as string) || '')

	if (!rawText.trim()) {
		return importFailure(intentKey, 'Paste the Recipe’s text first.')
	}

	if (rawText.length > MAX_RAW_TEXT_LENGTH) {
		return importFailure(
			intentKey,
			'That’s too much text. Paste only the Recipe.',
		)
	}

	const parsed = parseRecipeText(rawText)

	const recipe: ExtractedRecipe = {
		title: parsed.title || 'Untitled Recipe',
		description: parsed.description || null,
		notes: null,
		activeTime: null,
		totalTime: null,
		yieldAmount: parsed.yieldAmount ?? null,
		yieldLabel: parsed.yieldLabel ?? null,
		sourceUrl: '',
		metadataValueIds: [],
		rawText,
		ingredients: parsed.ingredients.map((ing) => ({
			name: ing.name,
			amount: ing.amount,
			unit: ing.unit,
			notes: ing.notes,
			isHeading: ing.isHeading,
		})),
		ingredientsCut: parsed.ingredientsCut,
		instructions: parsed.instructions,
	}

	return saveImportedRecipe(recipe, intentKey, user)
}
