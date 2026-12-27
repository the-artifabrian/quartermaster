import { type NavBarHandle } from '#app/components/nav-bar.tsx'
import { recipeImportNav } from '#app/utils/nav-back.ts'
import { useCallback, useEffect, useRef, useState } from 'react'
import { data, Form, Link, useActionData, useNavigation } from 'react-router'
import { Button } from '#app/components/ui/button.tsx'
import { Icon } from '#app/components/ui/icon.tsx'
import { Input } from '#app/components/ui/input.tsx'
import { Label } from '#app/components/ui/label.tsx'
import {
	SegmentedControl,
	tabPanelProps,
} from '#app/components/ui/segmented-control.tsx'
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

type ImportTab = 'url' | 'text' | 'image'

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
 * away mid-import) comes back as that tab's error, so what was typed, picked
 * or shared stays on the page. The server may still have saved it, so the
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

function formatFileSize(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`
	if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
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
	const actionIntent = actionData?.intent ?? null
	const existing = actionData ? actionData.existing : sharedExisting
	const offerShared =
		sharedUrl !== null && !sharedExisting && !actionData && progress === null

	const urlError =
		error && (actionIntent === 'fetch' || actionIntent === 'extract-url-text')
			? error
			: null
	const textError =
		error &&
		(actionIntent === 'import-text' ||
			actionIntent === 'parse-text' ||
			actionIntent === 'extract-text')
			? error
			: null
	const imageError = error && actionIntent === 'extract-image' ? error : null

	// Default to the tab that matches the last action
	const defaultTab: ImportTab =
		actionIntent === 'import-text' ||
		actionIntent === 'parse-text' ||
		actionIntent === 'extract-text'
			? 'text'
			: actionIntent === 'extract-image'
				? 'image'
				: 'url'
	const [activeTab, setActiveTab] = useState<ImportTab>(defaultTab)
	const [selectedImages, setSelectedImages] = useState<SelectedImage[]>([])
	const [imageTruncated, setImageTruncated] = useState(false)
	const focusTextOnTabRef = useRef(false)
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

	// A shared link goes through the offer's own form, shared screenshots
	// through the image form, and shared plain text through the text form,
	// each submitted as a tap would.
	const offerForm = useRef<HTMLFormElement>(null)
	const textForm = useRef<HTMLFormElement>(null)
	const textInput = useRef<HTMLTextAreaElement>(null)
	const imageForm = useRef<HTMLFormElement>(null)
	const imageInput = useRef<HTMLInputElement>(null)
	const [sharedImages, setSharedImages] = useState<File[] | null>(null)
	const [sharedText, setSharedText] = useState<string | null>(null)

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
	const importSharedImages = useCallback((files: File[]) => {
		setActiveTab('image')
		setSharedImages(files)
	}, [])
	const importSharedText = useCallback((text: string) => {
		setActiveTab('text')
		setSharedText(text)
	}, [])
	useShareImport({
		enabled: isNativeShell,
		sharedUrl,
		idle: navigation.state === 'idle',
		offerShowing: offerShared,
		importLink: importSharedLink,
		importImages: importSharedImages,
		importText: importSharedText,
	})
	// Focus the text input when switching from a URL error's Paste text button.
	useEffect(() => {
		if (activeTab !== 'text' || !focusTextOnTabRef.current) return
		focusTextOnTabRef.current = false
		textInput.current?.focus()
	}, [activeTab])
	// The text form is there once its tab shows. The text stays in the field,
	// so a failed import is one tap from trying again.
	useEffect(() => {
		const form = textForm.current
		const textarea = textInput.current
		if (!sharedText || activeTab !== 'text' || !form || !textarea) return
		textarea.value = sharedText
		setSharedText(null)
		form.requestSubmit()
	}, [sharedText, activeTab])
	// The image form is there once its tab shows. The files stay on its input,
	// so a failed import is one tap from trying again.
	useEffect(() => {
		const form = imageForm.current
		const input = imageInput.current
		if (!sharedImages || activeTab !== 'image' || !form || !input) return
		setInputFiles(input, sharedImages)
		replaceSelectedImages(sharedImages)
		setSharedImages(null)
		form.requestSubmit()
	}, [sharedImages, activeTab, replaceSelectedImages])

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
							<Button type="submit" size="sm" className="px-4 text-base">
								Import
							</Button>
						</Form>
						<Button asChild size="sm" variant="ghost" className="text-base">
							<Link to="/recipes/import" replace>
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

			{/* Input forms stay mounted while an import runs, so a failed one
			    comes back with everything that was typed or picked. */}
			<fieldset
				hidden={progress !== null || offerShared}
				disabled={isSubmitting}
			>
				<SegmentedControl
					role="tablist"
					idPrefix="import"
					aria-label="Import from"
					value={activeTab}
					onValueChange={setActiveTab}
					options={[
						{ value: 'url', label: 'From link' },
						{ value: 'text', label: 'From text' },
						{ value: 'image', label: 'From image' },
					]}
					className="mb-6 w-full"
				/>

				{activeTab === 'url' && (
					// The bare path, so a shared ?url= never outlives a submit.
					<Form
						{...tabPanelProps('import', 'url')}
						method="POST"
						action="/recipes/import"
						className="space-y-4"
					>
						<input type="hidden" name="intent" value="fetch" />
						<div className="space-y-2">
							<Label htmlFor="url">Recipe link</Label>
							<Input
								id="url"
								name="url"
								type="url"
								placeholder="https://example.com/recipe"
								defaultValue={(!sharedExisting && sharedUrl) || undefined}
								required
							/>
						</div>
						{urlError && (
							<div className={errorClass}>
								<p>{urlError}</p>
								<Button
									type="button"
									size="sm"
									variant="outline"
									className="text-foreground mt-3 text-base"
									onClick={() => {
										focusTextOnTabRef.current = true
										setActiveTab('text')
									}}
								>
									Paste text
								</Button>
							</div>
						)}
						<div className={actionsClass}>
							<Button type="submit" className={primaryActionClass}>
								Import
							</Button>
						</div>
					</Form>
				)}

				{activeTab === 'text' && (
					<Form
						ref={textForm}
						{...tabPanelProps('import', 'text')}
						method="POST"
						className="space-y-4"
					>
						<input type="hidden" name="intent" value="import-text" />
						<div className="space-y-2">
							<Label htmlFor="rawText">Recipe text</Label>
							<Textarea
								ref={textInput}
								id="rawText"
								name="rawText"
								placeholder="Paste the title, ingredients and steps"
								rows={8}
							/>
						</div>
						{textError && <div className={errorClass}>{textError}</div>}
						<div className={actionsClass}>
							<Button type="submit" className={primaryActionClass}>
								Import
							</Button>
						</div>
					</Form>
				)}

				{activeTab === 'image' && (
					<Form
						ref={imageForm}
						{...tabPanelProps('import', 'image')}
						method="POST"
						encType="multipart/form-data"
						className="space-y-4"
					>
						<input type="hidden" name="intent" value="extract-image" />
						<div className="space-y-2">
							<Label htmlFor="image">
								Upload screenshots (up to {MAX_IMPORT_IMAGE_COUNT})
							</Label>
							<Input
								ref={imageInput}
								id="image"
								name="image"
								type="file"
								accept="image/jpeg,image/png,image/webp"
								multiple
								onChange={(event) => {
									const input = event.currentTarget
									void fitImages(input).then((ok) => {
										if (ok) replaceSelectedImages(Array.from(input.files ?? []))
									})
								}}
							/>
							<p className="text-muted-foreground text-label">
								JPG, PNG or WebP. Large images are resized. Several screenshots
								make one Recipe.
							</p>
							{imageTruncated ? (
								<p role="status" className="text-muted-foreground text-label">
									Only the first {MAX_IMPORT_IMAGE_COUNT} screenshots will be
									imported.
								</p>
							) : null}
						</div>
						{selectedImages.length > 0 && (
							<ul
								aria-label="Selected screenshots"
								className="divide-border/50 divide-y rounded-lg border"
							>
								{selectedImages.map((image) => (
									<li
										key={image.id}
										className="flex items-center gap-3 p-2 pr-1"
									>
										{image.previewUrl ? (
											<img
												src={image.previewUrl}
												alt=""
												className="size-12 shrink-0 rounded-md object-cover"
											/>
										) : (
											<div className="bg-muted flex size-12 shrink-0 items-center justify-center rounded-md">
												<Icon
													name="camera"
													size="sm"
													className="text-muted-foreground"
												/>
											</div>
										)}
										<div className="min-w-0 flex-1">
											<p className="text-label truncate font-medium">
												{image.file.name}
											</p>
											<p className="text-muted-foreground text-label">
												{formatFileSize(image.file.size)}
											</p>
										</div>
										<Button
											type="button"
											variant="ghost"
											size="icon"
											className="shrink-0"
											disabled={preparingImages}
											aria-label={`Remove ${image.file.name}`}
											onClick={() => removeSelectedImage(image.id)}
										>
											<Icon name="cross-1" size="sm" />
										</Button>
									</li>
								))}
							</ul>
						)}
						{imageError && <div className={errorClass}>{imageError}</div>}
						<div className={actionsClass}>
							<Button
								type="submit"
								disabled={preparingImages}
								className={primaryActionClass}
							>
								Import
							</Button>
						</div>
					</Form>
				)}
			</fieldset>
		</div>
	)
}
