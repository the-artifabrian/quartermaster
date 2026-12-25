import { parseWithZod } from '@conform-to/zod/v4'
import * as cheerio from 'cheerio'
import {
	aiUsageLimitsFor,
	hasRemainingAiUsage,
} from '#app/utils/ai-rate-limit.server.ts'
import { isAnthropicConfigured } from '#app/utils/anthropic-json.server.ts'
import {
	ACCEPT_ENCODING,
	BodyTooLargeError,
	KEEP_BODY_ENCODED,
	readBoundedText,
	UnsupportedEncodingError,
} from '#app/utils/bounded-body.server.ts'
import {
	alreadyImported,
	findRecipeFromUrl,
	importFailure,
	saveImportedRecipe,
} from '#app/utils/import-recipe-save.server.ts'
import { isDemoUserId } from '#app/utils/demo-guard.server.ts'
import { importRecipePhoto } from '#app/utils/import-recipe-photo.server.ts'
import { fetchPublicUrl } from '#app/utils/public-url.server.ts'
import {
	extractRecipe,
	findRecipeInJsonLd,
	RecipeShapeError,
	recipePhotoUrls,
} from '#app/utils/recipe-jsonld.server.ts'
import {
	ImportUrlSchema,
	MAX_RAW_TEXT_LENGTH,
} from '#app/utils/recipe-validation.ts'

const STRIP_SELECTORS =
	'script, style, noscript, iframe, svg, canvas, template, nav, footer, aside, form, [hidden], [aria-hidden="true"]'
const BLOCK_SELECTORS =
	'p, div, li, tr, h1, h2, h3, h4, h5, h6, section, article, dt, dd, blockquote, pre, hr'
const MIN_MAIN_TEXT_LENGTH = 50

function removeComments($: cheerio.CheerioAPI) {
	const strip = (nodes: cheerio.Cheerio<any>) => {
		nodes.contents().each((_, node) => {
			if (node.type === 'comment') {
				$(node).remove()
			}
		})
	}
	strip($.root())
	$('*').each((_, element) => {
		strip($(element))
	})
}

function readableTextFromRoot(
	$: cheerio.CheerioAPI,
	root: cheerio.Cheerio<any>,
): string {
	const clone = root.clone()
	clone.find('br').replaceWith('\n')
	clone.find(BLOCK_SELECTORS).each((_, element) => {
		$(element).before('\n').after('\n')
	})
	return clone
		.text()
		.split('\n')
		.map((line) => line.replace(/[ \t\f\v]+/g, ' ').trim())
		.filter(Boolean)
		.join('\n')
		.trim()
}

function sliceUtf16Safe(value: string, maxLength: number): string {
	if (value.length <= maxLength) return value
	const code = value.charCodeAt(maxLength - 1)
	// Avoid splitting a UTF-16 surrogate pair.
	return code >= 0xd800 && code <= 0xdbff
		? value.slice(0, maxLength - 1)
		: value.slice(0, maxLength)
}

function extractReadableTextFromCheerio($: cheerio.CheerioAPI): string {
	removeComments($)
	$(STRIP_SELECTORS).remove()

	const mainCandidate = $('main, article').first()
	if (mainCandidate.length) {
		const mainText = readableTextFromRoot($, mainCandidate)
		if (mainText.length >= MIN_MAIN_TEXT_LENGTH) {
			return sliceUtf16Safe(mainText, MAX_RAW_TEXT_LENGTH)
		}
	}

	const body = $('body').length ? $('body') : $.root()
	return sliceUtf16Safe(readableTextFromRoot($, body), MAX_RAW_TEXT_LENGTH)
}

/**
 * Extract readable Recipe text from already-fetched HTML when no JSON-LD
 * Recipe is present. Strips boilerplate, comments, and scripts, and bounds the
 * result strictly to `MAX_RAW_TEXT_LENGTH` without splitting surrogate pairs.
 */
export function extractReadableTextFromHtml(html: string): string {
	return extractReadableTextFromCheerio(cheerio.load(html))
}

/** The `fetch` intent: read the Recipe from a page's JSON-LD and save it. */
export async function importFromUrl(
	formData: FormData,
	user: { userId: string; householdId: string; toTry?: boolean },
) {
	const submission = parseWithZod(formData, { schema: ImportUrlSchema })
	if (submission.status !== 'success') {
		return importFailure('fetch', 'Enter the full link, starting with https://')
	}

	const { url } = submission.value

	// A link the household already has opens nothing new, so a page shared
	// twice stays one Recipe. Checked before fetching: the answer is the same.
	const existing = await findRecipeFromUrl(user.householdId, url)
	if (existing) return alreadyImported('fetch', existing)

	// One deadline covers the headers and the body.
	const controller = new AbortController()
	const timeout = setTimeout(() => controller.abort(), 10000)
	try {
		// Checks the URL and every redirect hop before requesting it, so an
		// import can never reach this machine or the private network.
		const response = await fetchPublicUrl(url, {
			...KEEP_BODY_ENCODED,
			signal: controller.signal,
			headers: {
				'User-Agent':
					'Mozilla/5.0 (compatible; Quartermaster/1.0; +recipe-import)',
				Accept: 'text/html',
				'Accept-Encoding': ACCEPT_ENCODING,
			},
		})

		if (!response) {
			return importFailure(
				'fetch',
				'This link can’t be imported. Use a link to a public web page.',
			)
		}

		// Don't cancel the unread body here: in Bun, cancelling a body that was
		// never read pulls all of it into memory. The abort in `finally`
		// releases the connection instead.
		if (!response.ok) {
			return importFailure(
				'fetch',
				`Couldn’t open that page (error ${response.status})`,
			)
		}

		// Content-Length is the size on the wire, before decompression, so the
		// limit applies to the decoded body as it arrives.
		const html = await readBoundedText(response, {
			maxBytes: 5 * 1024 * 1024,
			signal: controller.signal,
		})
		const $ = cheerio.load(html)

		let recipeData: Record<string, unknown> | null = null

		$('script[type="application/ld+json"]').each((_, el) => {
			if (recipeData) return
			try {
				const parsed = JSON.parse($(el).html() || '')
				recipeData = findRecipeInJsonLd(parsed)
			} catch {
				// skip invalid JSON
			}
		})

		if (!recipeData) {
			const pageText = extractReadableTextFromCheerio($)
			if (pageText && isAnthropicConfigured()) {
				const limits = await aiUsageLimitsFor(
					user.userId,
					'recipe_extract_llm_call',
				)
				const canUseAi = await hasRemainingAiUsage(
					user.userId,
					'recipe_extract_llm_call',
					limits,
				)
				if (canUseAi) {
					return importFailure(
						'fetch',
						'No standard Recipe found on this page. You can read the page text with AI, or paste it instead.',
						400,
						{ aiFallback: { rawText: pageText, sourceUrl: url } },
					)
				}
			}
			return importFailure(
				'fetch',
				'This page has no Recipe Quartermaster can read. Paste the Recipe’s text instead.',
			)
		}

		let recipe
		try {
			recipe = extractRecipe(recipeData, url)
		} catch (error) {
			if (!(error instanceof RecipeShapeError)) throw error
			return importFailure(
				'fetch',
				'The Recipe on this page couldn’t be read. Paste its text instead.',
			)
		}

		// Relative photo URLs resolve against the page that answered, after
		// any redirects.
		const photoUrls = recipePhotoUrls(recipeData, response.url || url)
		// Photos are off in the demo, as they are on the Recipe forms. A failed
		// read only costs the photo.
		const withPhoto =
			photoUrls.length > 0 &&
			!(await isDemoUserId(user.userId).catch(() => true))
		return saveImportedRecipe(recipe, 'fetch', {
			...user,
			// The Recipe is saved first. Its photo has its own deadline and
			// never fails the import: without one it keeps the placeholder.
			afterCreate: withPhoto
				? (recipeId) =>
						importRecipePhoto(photoUrls, { userId: user.userId, recipeId })
				: undefined,
		})
	} catch (error) {
		const message =
			error instanceof BodyTooLargeError
				? 'This page is too big to import.'
				: error instanceof UnsupportedEncodingError
					? 'This page couldn’t be read. Paste the Recipe’s text instead.'
					: error instanceof Error && error.name === 'AbortError'
						? 'The site took too long to answer. Try again.'
						: 'Couldn’t open that link. Check it and try again.'
		return importFailure('fetch', message)
	} finally {
		clearTimeout(timeout)
		// Releases the page's connection. Bun keeps downloading a body that
		// was cancelled or left unread until its request is aborted.
		controller.abort()
	}
}
