import {
	MaxFileSizeExceededError,
	parseFormData,
	type FileUpload,
} from '@mjackson/form-data-parser'
import { rethrowUnreadableUpload } from '#app/utils/form-body.server.ts'
import { requireUserWithHousehold } from '#app/utils/household.server.ts'
import { importFailure } from '#app/utils/import-recipe-save.server.ts'
import {
	ACCEPTED_IMAGE_TYPES,
	importTextAuto,
	importWithAi,
	MAX_IMAGE_COUNT,
	MAX_IMAGE_SIZE,
} from './import-extract.server.ts'
import { importFromUrl } from './import-fetch.server.ts'
import { importFromText } from './import-parse-text.server.ts'

function isBareHttpUrl(value: string): boolean {
	const trimmed = value.trim()
	if (!trimmed || /\s/.test(trimmed)) return false
	try {
		const parsed = new URL(trimmed)
		return parsed.protocol === 'http:' || parsed.protocol === 'https:'
	} catch {
		return false
	}
}

/**
 * Reads the import form, with any screenshots, and hands it to its intent.
 * Every intent saves what it read and opens the new Recipe.
 */
export async function importAction(request: Request) {
	const { userId, householdId } = await requireUserWithHousehold(request)

	const imageFiles: FileUpload[] = []
	let formData: FormData

	const contentType = request.headers.get('content-type') || ''
	if (contentType.includes('multipart/form-data')) {
		try {
			formData = await parseFormData(
				request,
				{ maxFileSize: MAX_IMAGE_SIZE },
				async (file) => {
					if (file.fieldName === 'image') {
						if (imageFiles.length >= MAX_IMAGE_COUNT) return undefined
						if (file.size > MAX_IMAGE_SIZE) return undefined
						if (!ACCEPTED_IMAGE_TYPES.includes(file.type)) return undefined
						imageFiles.push(file)
						return file
					}
					return undefined
				},
			)
		} catch (error) {
			if (!(error instanceof MaxFileSizeExceededError)) {
				rethrowUnreadableUpload(error)
			}
			return importFailure(
				'extract-image',
				'Each image can be up to 5 MB. Choose a smaller one.',
			)
		}
	} else {
		formData = await request.formData()
	}

	const intent = formData.get('intent')
	const rawToTry = formData.get('toTry')
	const toTry =
		rawToTry !== null
			? rawToTry === 'true' || rawToTry === 'on' || rawToTry === '1'
			: !formData.has('toTryField')

	if (intent === 'fetch') {
		return importFromUrl(formData, { userId, householdId, toTry })
	}

	if (intent === 'import-text') {
		const rawText = (formData.get('rawText') as string) || ''
		if (isBareHttpUrl(rawText)) {
			const urlForm = new FormData()
			urlForm.set('url', rawText.trim())
			urlForm.set('toTry', String(toTry))
			return importFromUrl(urlForm, { userId, householdId, toTry })
		}
		return importTextAuto(formData, { userId, householdId, toTry })
	}

	if (intent === 'parse-text') {
		return importFromText(formData, { userId, householdId, toTry })
	}

	if (
		intent === 'extract-text' ||
		intent === 'extract-url-text' ||
		intent === 'extract-image'
	) {
		return importWithAi(formData, intent, {
			userId,
			householdId,
			toTry,
			imageFiles,
		})
	}

	return importFailure(null, 'Invalid action')
}
