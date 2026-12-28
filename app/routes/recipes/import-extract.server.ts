import { type FileUpload } from '@mjackson/form-data-parser'
import {
	aiUsageLimitsFor,
	aiUsageRefusal,
	claimAiUsage,
} from '#app/utils/ai-rate-limit.server.ts'
import {
	alreadyImported,
	findRecipeFromUrl,
	importFailure,
	saveImportedRecipe,
} from '#app/utils/import-recipe-save.server.ts'
import { type ExtractedRecipe } from '#app/utils/import-recipe-types.ts'
import { AI_FEATURE_USED } from '#app/utils/posthog-events.ts'
import { captureServerEvent } from '#app/utils/posthog.server.ts'
import { isAnthropicConfigured } from '#app/utils/anthropic-json.server.ts'
import {
	ALLOWED_IMAGE_MEDIA_TYPES,
	extractRecipeFromImages,
	extractRecipeFromText,
	type ExtractedRecipeFromLLM,
	type RecipeMetadataVocabulary,
} from '#app/utils/recipe-extract-llm.server.ts'
import {
	recipeMetadataOptions,
	type RecipeMetadataOptionRow,
} from '#app/utils/recipe-metadata.server.ts'
import {
	emptyRecipeMetadataGroups,
	groupRecipeMetadataValues,
	RECIPE_METADATA_DIMENSIONS,
	recipeMetadataIdentity,
	recipeMetadataNameKey,
} from '#app/utils/recipe-metadata.ts'
import {
	ImportUrlSchema,
	MAX_IMPORT_IMAGE_COUNT,
	MAX_IMPORT_IMAGE_SIZE,
	MAX_RAW_TEXT_LENGTH,
} from '#app/utils/recipe-validation.ts'
import { importFromText, normalizeRawText } from './import-parse-text.server.ts'
import {
	isTooBigToDecode,
	sniffImageType,
} from '#app/utils/recipe-photo.server.ts'

export const MAX_IMAGE_SIZE = MAX_IMPORT_IMAGE_SIZE
export const MAX_IMAGE_COUNT = MAX_IMPORT_IMAGE_COUNT
export const ACCEPTED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp']
export const COULD_NOT_READ_PAGE_ERROR =
	'Couldn’t read a Recipe from this page.'

/** Marks a successful import redirect as AI-assisted so the notice shows. */
function withAiFlag<T>(result: T): T {
	if (!(result instanceof Response)) return result
	const location = result.headers.get('location')
	if (!location) return result
	const url = new URL(location, 'http://local')
	url.searchParams.set('ai', '1')
	const headers = new Headers(result.headers)
	headers.set('location', `${url.pathname}${url.search}${url.hash}`)
	return new Response(result.body, {
		status: result.status,
		statusText: result.statusText,
		headers,
	}) as T
}

/** The names the extraction may choose from, per dimension. */
function metadataVocabulary(
	values: RecipeMetadataOptionRow[],
): RecipeMetadataVocabulary {
	const grouped = groupRecipeMetadataValues(values)
	const vocabulary = emptyRecipeMetadataGroups<string>()
	for (const dimension of RECIPE_METADATA_DIMENSIONS) {
		vocabulary[dimension] = grouped[dimension].map((value) => value.name)
	}
	return vocabulary
}

/**
 * The household rows behind the names the extraction matched. A matched name
 * is one the household already has, so this only looks rows up. It never
 * creates one, and a name it cannot place is simply not ticked.
 */
function matchedValueIds(
	values: RecipeMetadataOptionRow[],
	matched: RecipeMetadataVocabulary,
) {
	const grouped = groupRecipeMetadataValues(values)
	const idsByIdentity = new Map(
		RECIPE_METADATA_DIMENSIONS.flatMap((dimension) =>
			grouped[dimension].map(
				(value) =>
					[recipeMetadataIdentity(dimension, value.nameKey), value.id] as const,
			),
		),
	)
	return RECIPE_METADATA_DIMENSIONS.flatMap((dimension) =>
		matched[dimension].flatMap((name) => {
			const id = idsByIdentity.get(
				recipeMetadataIdentity(dimension, recipeMetadataNameKey(name)),
			)
			return id ? [id] : []
		}),
	)
}

/** Whether the image's header says it costs more to decode than a photo may. */
async function isTooBigToRead(buffer: ArrayBuffer) {
	const { default: sharp } = await import('sharp')
	// The header alone, so no limit is needed to read it.
	const metadata = await sharp(buffer, { limitInputPixels: false })
		.metadata()
		.catch(() => null)
	return metadata !== null && isTooBigToDecode(metadata)
}

function validatedSourceUrl(formData: FormData): string {
	const raw = formData.get('sourceUrl')
	if (typeof raw !== 'string' || !raw.trim()) return ''
	const parsed = ImportUrlSchema.safeParse({ url: raw.trim() })
	if (!parsed.success) return ''
	try {
		const url = new URL(parsed.data.url)
		return url.protocol === 'http:' || url.protocol === 'https:'
			? parsed.data.url
			: ''
	} catch {
		return ''
	}
}

function sliceUtf16Safe(value: string, maxLength: number): string {
	if (value.length <= maxLength) return value
	const code = value.charCodeAt(maxLength - 1)
	return code >= 0xd800 && code <= 0xdbff
		? value.slice(0, maxLength - 1)
		: value.slice(0, maxLength)
}

function toExtractedRecipe(
	llmResult: ExtractedRecipeFromLLM,
	metadataValues: RecipeMetadataOptionRow[],
	{ rawText, sourceUrl }: { rawText: string; sourceUrl: string },
): ExtractedRecipe {
	return {
		title: llmResult.title,
		description: llmResult.description,
		notes: llmResult.notes,
		activeTime: llmResult.activeTime,
		totalTime: llmResult.totalTime,
		yieldAmount: llmResult.yieldAmount,
		yieldLabel: llmResult.yieldLabel,
		sourceUrl,
		metadataValueIds: matchedValueIds(metadataValues, llmResult.metadata),
		rawText: sliceUtf16Safe(rawText, MAX_RAW_TEXT_LENGTH),
		ingredients: llmResult.ingredients.map((ing) => ({
			name: ing.name,
			amount: ing.amount ?? undefined,
			unit: ing.unit ?? undefined,
			notes: ing.notes ?? undefined,
			isHeading: ing.isHeading,
		})),
		instructions: llmResult.instructions,
	}
}

/**
 * The unified `import-text` intent: reads pasted text with AI when
 * `ANTHROPIC_API_KEY` is configured and daily usage caps allow it; otherwise
 * (or when AI fails before saving) falls back cleanly to local parsing.
 */
export async function importTextAuto(
	formData: FormData,
	user: { userId: string; householdId: string; toTry?: boolean },
) {
	const rawText = normalizeRawText((formData.get('rawText') as string) || '')

	if (!rawText.trim()) {
		return importFailure('import-text', 'Paste the Recipe’s text first.')
	}

	if (rawText.length > MAX_RAW_TEXT_LENGTH) {
		return importFailure(
			'import-text',
			'That’s too much text. Paste only the Recipe.',
		)
	}

	const sourceUrl = validatedSourceUrl(formData)
	if (sourceUrl) {
		const existing = await findRecipeFromUrl(user.householdId, sourceUrl)
		if (existing) return alreadyImported('import-text', existing)
	}

	if (!isAnthropicConfigured()) {
		return importFromText(formData, user, 'import-text')
	}

	const metadataValues = await recipeMetadataOptions(user.householdId)
	const vocabulary = metadataVocabulary(metadataValues)

	const limits = await aiUsageLimitsFor(user.userId, 'recipe_extract_llm_call')
	const usage = await claimAiUsage(
		user.userId,
		'recipe_extract_llm_call',
		limits,
	)
	if (!usage.allowed) {
		return importFromText(formData, user, 'import-text')
	}

	const startedAt = performance.now()
	const llmResult = await extractRecipeFromText(rawText, vocabulary)
	const durationMs = Math.round(performance.now() - startedAt)

	if ('error' in llmResult) {
		if (llmResult.refundable) await usage.refund()
		return importFromText(formData, user, 'import-text')
	}

	const recipe = toExtractedRecipe(llmResult, metadataValues, {
		rawText,
		sourceUrl,
	})

	captureServerEvent(user.userId, AI_FEATURE_USED, {
		feature: 'recipe_extract',
		source: 'text',
		duration_ms: durationMs,
	})

	return withAiFlag(await saveImportedRecipe(recipe, 'import-text', user))
}

/**
 * Automatically extracts a Recipe from already-fetched non-JSON-LD page text
 * inside the same `fetch` request. Returns plain copy on failure/unavailability
 * and never bounces raw scraped page text back to the client.
 */
export async function extractAndSaveUrlText({
	rawText,
	sourceUrl,
	userId,
	householdId,
	toTry = false,
}: {
	rawText: string
	sourceUrl: string
	userId: string
	householdId: string
	toTry?: boolean
}) {
	if (!rawText.trim() || !isAnthropicConfigured()) {
		return importFailure('fetch', COULD_NOT_READ_PAGE_ERROR)
	}

	const limits = await aiUsageLimitsFor(userId, 'recipe_extract_llm_call')
	const usage = await claimAiUsage(userId, 'recipe_extract_llm_call', limits)
	if (!usage.allowed) {
		return importFailure('fetch', COULD_NOT_READ_PAGE_ERROR)
	}

	const metadataValues = await recipeMetadataOptions(householdId)
	const vocabulary = metadataVocabulary(metadataValues)

	const startedAt = performance.now()
	const llmResult = await extractRecipeFromText(rawText, vocabulary)
	const durationMs = Math.round(performance.now() - startedAt)

	if ('error' in llmResult) {
		if (llmResult.refundable) await usage.refund()
		return importFailure('fetch', COULD_NOT_READ_PAGE_ERROR, 422)
	}

	const recipe = toExtractedRecipe(llmResult, metadataValues, {
		rawText,
		sourceUrl,
	})

	captureServerEvent(userId, AI_FEATURE_USED, {
		feature: 'recipe_extract',
		source: 'url_text',
		duration_ms: durationMs,
	})

	const saved = await saveImportedRecipe(recipe, 'fetch', {
		userId,
		householdId,
		toTry,
	})
	if (saved instanceof Response) return withAiFlag(saved)
	// Preserve alreadyImported responses and transient 503 save failures;
	// normalize only empty-recipe failures to plain copy.
	if (typeof saved === 'object' && saved !== null) {
		const initStatus =
			'init' in saved
				? (saved as { init?: { status?: number } }).init?.status
				: undefined
		const existing =
			'data' in saved
				? (saved as { data?: { existing?: unknown } }).data?.existing
				: undefined
		if (existing || (initStatus !== undefined && initStatus >= 500)) {
			return saved
		}
	}
	return importFailure('fetch', COULD_NOT_READ_PAGE_ERROR)
}

/**
 * The `extract-text`, `extract-url-text`, and `extract-image` intents: text,
 * fallback page text, or screenshots read by the AI extraction and saved.
 */
export async function importWithAi(
	formData: FormData,
	intentKey: 'extract-text' | 'extract-url-text' | 'extract-image',
	{
		userId,
		householdId,
		toTry = false,
		imageFiles,
	}: {
		userId: string
		householdId: string
		toTry?: boolean
		imageFiles: FileUpload[]
	},
) {
	const isTextIntent =
		intentKey === 'extract-text' || intentKey === 'extract-url-text'
	const rawText = normalizeRawText((formData.get('rawText') as string) || '')

	if (isTextIntent && !rawText.trim()) {
		return importFailure(intentKey, 'Paste the Recipe’s text first.')
	}

	if (intentKey === 'extract-image' && imageFiles.length === 0) {
		return importFailure(intentKey, 'Choose at least one screenshot.')
	}

	if (isTextIntent && rawText.length > MAX_RAW_TEXT_LENGTH) {
		return importFailure(
			intentKey,
			'That’s too much text. Paste only the Recipe.',
		)
	}

	const sourceUrl = isTextIntent ? validatedSourceUrl(formData) : ''
	if (sourceUrl) {
		const existing = await findRecipeFromUrl(householdId, sourceUrl)
		if (existing) return alreadyImported(intentKey, existing)
	}

	// The images are checked before the claim, so a bad file spends nothing.
	const validatedImages: Array<{ base64: string; mediaType: string }> = []
	if (intentKey === 'extract-image') {
		for (const file of imageFiles) {
			const buffer = await file.arrayBuffer()

			// Re-check actual buffer size (stream-level check may use client-reported size)
			if (buffer.byteLength > MAX_IMAGE_SIZE) {
				return importFailure(
					intentKey,
					'Each image can be up to 5 MB. Choose a smaller one.',
				)
			}

			// Validate magic bytes; don't trust client-provided Content-Type
			const detectedType = sniffImageType(new Uint8Array(buffer))
			if (
				!detectedType ||
				!ALLOWED_IMAGE_MEDIA_TYPES.includes(
					detectedType as (typeof ALLOWED_IMAGE_MEDIA_TYPES)[number],
				)
			) {
				return importFailure(
					intentKey,
					'We can’t use one of the images. Choose a JPG, PNG or WebP.',
				)
			}

			// The header alone gives the size, so an oversized image is
			// refused before it spends a use or gets decoded. A header sharp
			// can't read is left for the extraction to refuse, as before.
			if (await isTooBigToRead(buffer)) {
				return importFailure(
					intentKey,
					'One of the images is too big to read. Try a smaller one.',
				)
			}

			validatedImages.push({
				base64: Buffer.from(buffer).toString('base64'),
				mediaType: detectedType,
			})
		}
	}

	const metadataValues = await recipeMetadataOptions(householdId)
	const vocabulary = metadataVocabulary(metadataValues)

	const limits = await aiUsageLimitsFor(userId, 'recipe_extract_llm_call')
	const usage = await claimAiUsage(userId, 'recipe_extract_llm_call', limits)
	if (!usage.allowed) {
		const refusal = aiUsageRefusal(usage.reason, {
			limits,
			uses: 'AI imports',
			keepGoing: 'keep importing',
			unavailable: "Couldn't start the import just now.",
		})
		return importFailure(intentKey, refusal.error, refusal.status)
	}

	let llmResult: Awaited<ReturnType<typeof extractRecipeFromText>>
	let durationMs: number

	if (intentKey === 'extract-image') {
		const startedAt = performance.now()
		llmResult = await extractRecipeFromImages(validatedImages, vocabulary)
		durationMs = Math.round(performance.now() - startedAt)
	} else {
		const startedAt = performance.now()
		llmResult = await extractRecipeFromText(rawText, vocabulary)
		durationMs = Math.round(performance.now() - startedAt)
	}

	if ('error' in llmResult) {
		if (llmResult.refundable) await usage.refund()
		return importFailure(intentKey, llmResult.error, 422)
	}

	const recipe = toExtractedRecipe(llmResult, metadataValues, {
		rawText: isTextIntent ? rawText : JSON.stringify(llmResult, null, 2),
		sourceUrl,
	})

	captureServerEvent(userId, AI_FEATURE_USED, {
		feature: 'recipe_extract',
		source:
			intentKey === 'extract-image'
				? 'image'
				: intentKey === 'extract-url-text'
					? 'url_text'
					: 'text',
		...(intentKey === 'extract-image' && {
			image_count: imageFiles.length,
		}),
		// Wall time of the model call, image preparation included, to compare
		// models in PostHog.
		duration_ms: durationMs,
	})

	return withAiFlag(
		await saveImportedRecipe(recipe, intentKey, { userId, householdId, toTry }),
	)
}
