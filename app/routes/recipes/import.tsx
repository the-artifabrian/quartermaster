import { type NavBarHandle } from '#app/components/nav-bar.tsx'
import { recipeImportNav } from '#app/utils/nav-back.ts'
import { useCallback, useEffect, useRef, useState } from 'react'
import { data, Form, Link, useActionData, useNavigation } from 'react-router'
import { Button } from '#app/components/ui/button.tsx'
import { Icon } from '#app/components/ui/icon.tsx'
import { Label } from '#app/components/ui/label.tsx'
import { Switch } from '#app/components/ui/switch.tsx'
import { Textarea } from '#app/components/ui/textarea.tsx'
import { useIsNativeShell } from '#app/utils/request-info.ts'
import { useFitFileInput } from '#app/utils/downscale-image.ts'
import { findRecipeFromUrl } from '#app/utils/import-recipe-save.server.ts'
import { importUrlFromSearch } from '#app/utils/import-url.ts'
import { isNetworkFailure } from '#app/utils/network-failure.ts'
import {
	MAX_IMPORT_IMAGE_COUNT,
	MAX_IMPORT_IMAGE_SIZE,
} from '#app/utils/recipe-validation.ts'
import {
	currentSharePage,
	discardShareImport,
	dropStaleShareImport,
	SHARE_IMPORT_EVENT,
	takeShareImport,
} from '#app/utils/shell-bridge.ts'
import { requireUserWithHousehold } from '#app/utils/household.server.ts'
import { type Route } from './+types/import.ts'
import { importAction } from './import-action.server.ts'
import { PushLink } from '#app/components/push-link.tsx'

export const handle: NavBarHandle = {
	nav: recipeImportNav,
	navColumn: 'form',
}

export const meta: Route.MetaFunction = () => {
	return [{ title: 'Import Recipe | Quartermaster' }]
}

export async function loader({ request }: Route.LoaderArgs) {
	const { householdId } = await requireUserWithHousehold(request)
	const sharedUrl = importUrlFromSearch(new URL(request.url).search)
	return {
		sharedUrl,
		// A shared link the household already has says so straight away. Only
		// a read, so it is safe on load, unlike the import itself.
		sharedExisting: sharedUrl
			? await findRecipeFromUrl(householdId, sharedUrl)
			: null,
	}
}

// Not URL.canParse: this runs in the browser, and Safari before 17 lacks it.
function hostOf(url: string | null) {
	try {
		return url ? new URL(url).hostname.replace(/^www\./, '') : null
	} catch {
		return null
	}
}

function isSingleHttpUrl(value: string): boolean {
	const trimmed = value.trim()
	if (!trimmed || /\s/.test(trimmed)) return false
	try {
		const parsed = new URL(trimmed)
		return parsed.protocol === 'http:' || parsed.protocol === 'https:'
	} catch {
		return false
	}
}

/** What the page says while an import reads its source and saves it. */
function importProgress(intent: string, url: string | null) {
	const host = hostOf(url)
	switch (intent) {
		case 'fetch':
			return {
				title: host ? `Importing from ${host}…` : 'Importing the page…',
				hint: null,
			}
		case 'import-text':
		case 'parse-text':
			return { title: 'Reading your text…', hint: null }
		case 'extract-image':
			return {
				title: 'Reading your screenshots…',
				hint: 'This can take a little while.',
			}
		default:
			return null
	}
}

export async function action({ request }: Route.ActionArgs) {
	return importAction(request)
}

const IMPORT_INTENTS = new Set([
	'fetch',
	'import-text',
	'parse-text',
	'extract-text',
	'extract-url-text',
	'extract-image',
])

/**
 * An import that got no answer (offline, a dropped connection, the app put
 * away mid-import) comes back as an error, so what was typed, picked or
 * shared stays on the page. The server may still have saved it, so the
 * message says to look first. A 503, so the loaders do not run again into the
 * same dead connection. Anything else, a redirect included, goes on as before.
 */
export async function clientAction({
	request,
	serverAction,
}: Route.ClientActionArgs) {
	const intent = (await request.clone().formData()).get('intent')
	try {
		return await serverAction()
	} catch (error) {
		if (!isNetworkFailure(error) || typeof intent !== 'string') throw error
		if (!IMPORT_INTENTS.has(intent)) throw error
		return data(
			{
				intent: intent as
					| 'fetch'
					| 'import-text'
					| 'parse-text'
					| 'extract-text'
					| 'extract-url-text'
					| 'extract-image',
				error:
					'Couldn’t reach Quartermaster to confirm the import. Check your Recipes before you try again.',
				existing: null,
			},
			{ status: 503 },
		)
	}
}

/**
 * What the iOS app's own Share Extension shares imports at once, as if Import
 * had been tapped: a link on the page that offers that link, screenshots or
 * plain text on the plain import page. Only the shell can hand a share over
 * (iOS README, "Share import"); a link from a site or another app, or a typed
 * URL, still waits for the tap.
 */
function useShareImport({
	enabled,
	sharedUrl,
	idle,
	offerShowing,
	importLink,
	importImages,
	importText,
}: {
	enabled: boolean
	sharedUrl: string | null
	/** No navigation or submission in flight. */
	idle: boolean
	/** The page offers its shared link ("Import this Recipe?"). */
	offerShowing: boolean
	importLink: () => void
	importImages: (files: File[]) => void
	importText: (text: string) => void
}) {
	useEffect(() => {
		if (!enabled) return
		function take() {
			// The router moves the URL before this page renders the new one;
			// the effect runs again for that render.
			if (importUrlFromSearch(window.location.search) !== sharedUrl) return
			// A share handed to another page, or too long ago, never acts.
			const where = currentSharePage()
			dropStaleShareImport(where)
			// A navigation in flight may still take the page away: the share
			// waits, and the effect runs again once it settles. If the page
			// goes, it goes with it (below).
			if (!idle) return
			const share = takeShareImport(MAX_IMPORT_IMAGE_COUNT, where)
			if (!share) return
			if (share.kind === 'link') {
				if (share.url === sharedUrl && offerShowing) importLink()
			} else if (sharedUrl === null) {
				if (share.kind === 'images') importImages(share.files)
				else importText(share.text)
			}
		}
		take()
		window.addEventListener(SHARE_IMPORT_EVENT, take)
		return () => window.removeEventListener(SHARE_IMPORT_EVENT, take)
	}, [
		enabled,
		sharedUrl,
		idle,
		offerShowing,
		importLink,
		importImages,
		importText,
	])

	// A share handed over while this page was being left never outlives it.
	useEffect(() => discardShareImport, [])
}

// On a phone an import's buttons are a full-width stack, 48px tall with 16px
// labels, up to where the phone layout ends. Wider, they sit in a row at the
// right.
const actionsClass =
	'flex flex-col-reverse gap-2 not-phone:sm:flex-row not-phone:sm:justify-end not-phone:sm:gap-4'
const actionClass = 'phone:h-12'
const primaryActionClass = `${actionClass} font-semibold`
const errorClass =
	'border-destructive bg-destructive/5 text-foreground-destructive rounded-lg border p-4 text-label'

type SelectedImage = {
	id: string
	file: File
	previewUrl: string | null
}

function makePreviewUrl(file: File): string | null {
	return typeof URL.createObjectURL === 'function'
		? URL.createObjectURL(file)
		: null
}

function revokePreviewUrl(url: string | null) {
	if (url && typeof URL.revokeObjectURL === 'function') {
		URL.revokeObjectURL(url)
	}
}

function setInputFiles(input: HTMLInputElement | null, files: File[]) {
	if (!input) return
	const transfer = new DataTransfer()
	for (const file of files) transfer.items.add(file)
	input.files = transfer.files
}

function selectedImagesFromFiles(files: File[]): SelectedImage[] {
	return files.slice(0, MAX_IMPORT_IMAGE_COUNT).map((file, index) => ({
		id: `${file.name}-${file.lastModified}-${file.size}-${index}`,
		file,
		previewUrl: makePreviewUrl(file),
	}))
}

export default function ImportRecipe({ loaderData }: Route.ComponentProps) {
	const { sharedUrl, sharedExisting } = loaderData
	const actionData = useActionData<typeof action>()
	const navigation = useNavigation()

	const isSubmitting = navigation.state !== 'idle'
	// An import's submission, until the Recipe it saved has loaded.
	const progress =
		navigation.formAction?.split('?')[0] === '/recipes/import' &&
		navigation.formData
			? importProgress(
					String(navigation.formData.get('intent')),
					navigation.formData.get('url') as string | null,
				)
			: null

	const error = actionData?.error ?? null
	const existing = actionData ? actionData.existing : sharedExisting
	const offerShared =
		sharedUrl !== null && !sharedExisting && !actionData && progress === null

	const [composerValue, setComposerValue] = useState(
		() => (!sharedExisting && sharedUrl) || '',
	)
	const [saveToTry, setSaveToTry] = useState(true)
	const [selectedImages, setSelectedImages] = useState<SelectedImage[]>([])
	const [imageTruncated, setImageTruncated] = useState(false)
	const selectedImagesRef = useRef<SelectedImage[]>([])
	selectedImagesRef.current = selectedImages
	useEffect(() => {
		return () => {
			for (const image of selectedImagesRef.current) {
				revokePreviewUrl(image.previewUrl)
			}
		}
	}, [])
	const { preparing: preparingImages, fit: fitImages } = useFitFileInput(
		MAX_IMPORT_IMAGE_SIZE,
	)
	const isNativeShell = useIsNativeShell()

	// Keep the smart composer populated if a shared link arrives on navigation.
	useEffect(() => {
		if (sharedUrl && !sharedExisting) {
			setComposerValue(sharedUrl)
		}
	}, [sharedUrl, sharedExisting])

	const hasImages = selectedImages.length > 0
	const detectedMode: 'image' | 'url' | 'text' = hasImages
		? 'image'
		: isSingleHttpUrl(composerValue)
			? 'url'
			: 'text'

	// A shared link goes through the offer's own form; shared screenshots and
	// shared plain text go through the unified capture form, each submitted as
	// a tap would.
	const offerForm = useRef<HTMLFormElement>(null)
	const captureForm = useRef<HTMLFormElement>(null)
	const captureInput = useRef<HTMLTextAreaElement>(null)
	const imageInput = useRef<HTMLInputElement>(null)
	const [sharedImages, setSharedImages] = useState<File[] | null>(null)
	const [sharedText, setSharedText] = useState<string | null>(null)

	const clearSelectedImages = useCallback(() => {
		for (const image of selectedImagesRef.current) {
			revokePreviewUrl(image.previewUrl)
		}
		selectedImagesRef.current = []
		setImageTruncated(false)
		setInputFiles(imageInput.current, [])
		setSelectedImages([])
	}, [])

	const replaceSelectedImages = useCallback((files: File[]) => {
		for (const image of selectedImagesRef.current) {
			revokePreviewUrl(image.previewUrl)
		}
		const truncated = files.length > MAX_IMPORT_IMAGE_COUNT
		const kept = files.slice(0, MAX_IMPORT_IMAGE_COUNT)
		if (truncated) setInputFiles(imageInput.current, kept)
		setImageTruncated(truncated)
		const next = selectedImagesFromFiles(kept)
		selectedImagesRef.current = next
		setSelectedImages(next)
	}, [])

	const removeSelectedImage = (id: string) => {
		if (preparingImages) return
		const removed = selectedImagesRef.current.find((image) => image.id === id)
		if (removed) revokePreviewUrl(removed.previewUrl)
		const next = selectedImagesRef.current.filter((image) => image.id !== id)
		selectedImagesRef.current = next
		setImageTruncated(false)
		setInputFiles(
			imageInput.current,
			next.map((item) => item.file),
		)
		setSelectedImages(next)
	}

	const importSharedLink = useCallback(
		() => offerForm.current?.requestSubmit(),
		[],
	)
	const importSharedImages = useCallback(
		(files: File[]) => {
			replaceSelectedImages(files)
			setSharedImages(files)
		},
		[replaceSelectedImages],
	)
	const importSharedText = useCallback(
		(text: string) => {
			clearSelectedImages()
			setComposerValue(text)
			setSharedText(text)
		},
		[clearSelectedImages],
	)
	useShareImport({
		enabled: isNativeShell,
		sharedUrl,
		idle: navigation.state === 'idle',
		offerShowing: offerShared,
		importLink: importSharedLink,
		importImages: importSharedImages,
		importText: importSharedText,
	})

	// Shared plain text submits once rendered in the unified composer without
	// attached screenshots. Bare URLs stay on the URL path (`fetch`), while
	// multi-line or non-URL text submits as `import-text`.
	useEffect(() => {
		const form = captureForm.current
		const textarea = captureInput.current
		if (
			sharedText === null ||
			hasImages ||
			composerValue !== sharedText ||
			!form ||
			!textarea
		) {
			return
		}
		setSharedText(null)
		form.requestSubmit()
	}, [sharedText, hasImages, composerValue])

	// Shared screenshots submit once rendered with multipart encoding and
	// intent=extract-image. The files stay on the input so a failed import is
	// one tap from trying again.
	useEffect(() => {
		const form = captureForm.current
		const input = imageInput.current
		if (!sharedImages || detectedMode !== 'image' || !form || !input) return
		setInputFiles(input, sharedImages)
		setSharedImages(null)
		form.requestSubmit()
	}, [sharedImages, detectedMode])

	const submitIntent =
		detectedMode === 'image'
			? 'extract-image'
			: detectedMode === 'url'
				? 'fetch'
				: 'import-text'

	return (
		<div className="container-form py-6 pb-[calc(var(--bottom-nav-h)+1rem+var(--bottom-nav-inset))] md:pb-6">
			<h1 className="text-edit-title mb-6 font-serif">Import Recipe</h1>

			{progress ? (
				<div
					role="status"
					className="flex flex-col items-center gap-2 py-16 text-center"
				>
					<Icon
						name="update"
						className="text-muted-foreground mb-2 size-6 animate-spin"
					/>
					<p className="text-item-name font-medium">{progress.title}</p>
					{progress.hint ? (
						<p className="text-muted-foreground text-label">{progress.hint}</p>
					) : null}
					<p className="text-muted-foreground text-label">
						It opens as soon as it’s saved.
					</p>
				</div>
			) : null}

			{/* A share sheet opens this page with ?url=…. An import saves, and any
			    site can link here, so the link waits for a tap; it is never
			    fetched on load. A share through the iOS app's own Share
			    Extension submits it at once (useShareImport). The tap posts to
			    the bare path and replaces this history entry, so Back or a
			    reload never offers it again. */}
			{offerShared ? (
				<div className="bg-muted/40 mb-6 rounded-lg p-4">
					<h2 className="font-medium">Import this Recipe?</h2>
					<p className="text-muted-foreground text-label mt-1 wrap-anywhere">
						{sharedUrl}
					</p>
					<div className="mt-3 flex flex-wrap gap-2">
						<Form
							ref={offerForm}
							method="POST"
							action="/recipes/import"
							replace
						>
							<input type="hidden" name="intent" value="fetch" />
							<input type="hidden" name="url" value={sharedUrl} />
							<input type="hidden" name="toTryField" value="1" />
							<input
								type="hidden"
								name="toTry"
								value={saveToTry ? 'true' : 'false'}
							/>
							<Button type="submit" size="sm" className="px-4 text-base">
								Import
							</Button>
						</Form>
						<Button asChild size="sm" variant="ghost" className="text-base">
							<Link
								to="/recipes/import"
								replace
								onClick={() => setComposerValue('')}
							>
								Use another link
							</Link>
						</Button>
					</div>
				</div>
			) : null}

			{existing && !progress ? (
				<div role="status" className="bg-muted/40 mb-6 rounded-lg p-4">
					<p className="font-medium">Already in your Recipes</p>
					<p className="text-muted-foreground text-label mt-1 wrap-anywhere">
						It’s saved as “{existing.title}”.
					</p>
					<Button asChild size="sm" className="mt-3 px-4 text-base">
						<PushLink to={`/recipes/${existing.id}`}>Open it</PushLink>
					</Button>
				</div>
			) : null}

			{/* The capture form stays mounted while an import runs, so a failed
			    one comes back with everything that was typed or picked. */}
			<fieldset
				hidden={progress !== null || offerShared}
				disabled={isSubmitting}
				className={progress !== null || offerShared ? 'hidden' : undefined}
			>
				<Form
					ref={captureForm}
					method="POST"
					action="/recipes/import"
					encType={
						detectedMode === 'image'
							? 'multipart/form-data'
							: 'application/x-www-form-urlencoded'
					}
					className="space-y-5"
				>
					<input type="hidden" name="intent" value={submitIntent} />
					{detectedMode === 'url' ? (
						<input type="hidden" name="url" value={composerValue.trim()} />
					) : null}
					<input type="hidden" name="toTryField" value="1" />
					<input
						type="hidden"
						name="toTry"
						value={saveToTry ? 'true' : 'false'}
					/>

					<div className="space-y-2">
						<Label htmlFor="capture">Link or Recipe text</Label>
						<Textarea
							ref={captureInput}
							id="capture"
							name="rawText"
							value={composerValue}
							onChange={(event) => setComposerValue(event.target.value)}
							placeholder="Paste a link, or the ingredients and steps"
							rows={4}
							className="max-h-[360px] min-h-[120px] [field-sizing:content] resize-none"
						/>
					</div>

					<div className="space-y-2">
						<p className="text-muted-foreground text-label font-semibold">
							Screenshots
						</p>
						<div className="flex flex-wrap items-center gap-2.5">
							{selectedImages.map((image, index) => (
								<div
									key={image.id}
									data-screenshot-preview=""
									className="border-border bg-muted relative size-[72px] shrink-0 overflow-hidden rounded-lg border"
								>
									{image.previewUrl ? (
										<img
											src={image.previewUrl}
											alt={`Screenshot ${index + 1}`}
											className="size-full object-cover"
										/>
									) : (
										<div className="flex size-full items-center justify-center">
											<Icon
												name="camera"
												size="sm"
												className="text-muted-foreground"
											/>
										</div>
									)}
									<button
										type="button"
										disabled={preparingImages}
										aria-label={`Remove screenshot ${index + 1}`}
										onClick={() => removeSelectedImage(image.id)}
										className="bg-background/90 text-foreground border-border/80 absolute top-1 right-1 flex size-6 items-center justify-center rounded-full border shadow-sm transition-opacity hover:opacity-100 active:opacity-70"
									>
										<Icon name="cross-1" size="xs" />
									</button>
								</div>
							))}

							<div className="relative">
								<input
									ref={imageInput}
									id="image"
									name="image"
									type="file"
									accept="image/jpeg,image/png,image/webp"
									multiple
									aria-label={`Upload screenshots (up to ${MAX_IMPORT_IMAGE_COUNT})`}
									tabIndex={
										selectedImages.length >= MAX_IMPORT_IMAGE_COUNT
											? -1
											: undefined
									}
									className="peer sr-only"
									onChange={(event) => {
										const input = event.currentTarget
										void fitImages(input).then((ok) => {
											if (ok) {
												replaceSelectedImages(Array.from(input.files ?? []))
											}
										})
									}}
								/>
								{selectedImages.length < MAX_IMPORT_IMAGE_COUNT ? (
									<label
										htmlFor="image"
										className="border-border/80 bg-muted/30 hover:bg-muted/60 text-muted-foreground hover:text-foreground ring-ring ring-offset-background flex size-[72px] cursor-pointer flex-col items-center justify-center gap-1 rounded-lg border border-dashed text-xs transition-colors peer-focus-visible:ring-2"
									>
										<Icon name="plus" size="sm" />
										<span>Add</span>
									</label>
								) : null}
							</div>
						</div>
						{imageTruncated ? (
							<p role="status" className="text-muted-foreground text-label">
								Only the first {MAX_IMPORT_IMAGE_COUNT} screenshots will be
								imported.
							</p>
						) : hasImages && composerValue.trim() ? (
							<p role="status" className="text-muted-foreground text-label">
								Only your screenshots will be imported.
							</p>
						) : (
							<p className="text-muted-foreground text-label">
								Optional. Add up to {MAX_IMPORT_IMAGE_COUNT} screenshots of a
								Recipe.
							</p>
						)}
					</div>

					<div className="border-border/50 flex min-h-11 items-center justify-between gap-4 border-t pt-4">
						<label htmlFor="save-to-try" className="min-w-0 flex-1">
							<span className="text-foreground block text-base font-medium">
								Save to try
							</span>
							<span className="text-muted-foreground text-label block">
								Keeps it easy to find until you cook it.
							</span>
						</label>
						<Switch
							id="save-to-try"
							checked={saveToTry}
							onCheckedChange={setSaveToTry}
						/>
					</div>

					{error ? (
						<div role="alert" className={errorClass}>
							{error}
						</div>
					) : null}

					<div className={actionsClass}>
						<Button
							type="submit"
							disabled={preparingImages}
							className={primaryActionClass}
						>
							Import
						</Button>
					</div>

					<div className="pt-1 text-center not-phone:sm:text-right">
						<PushLink
							to="/recipes/new"
							className="text-muted-foreground hover:text-foreground text-label inline-flex min-h-11 items-center font-medium underline underline-offset-4 transition-colors"
						>
							Write from scratch
						</PushLink>
					</div>
				</Form>
			</fieldset>
		</div>
	)
}
