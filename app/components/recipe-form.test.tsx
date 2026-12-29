/**
 * @vitest-environment jsdom
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createRoutesStub } from 'react-router'
import { expect, test, vi } from 'vitest'
import { RECIPE_FORM_ID, RecipeForm } from './recipe-form.tsx'
import { TooltipProvider } from './ui/tooltip.tsx'

test('Recipe form reopens explicit time and typed yield values for editing', () => {
	const Stub = createRoutesStub([
		{
			path: '/',
			Component: () => (
				<RecipeForm
					recipe={{
						id: 'recipe-1',
						title: 'Braided loaf',
						activeTime: 25,
						totalTime: 180,
						yieldAmount: 2.5,
						yieldLabel: 'large braided loaves',
						ingredients: [{ id: 'ingredient-1', name: 'flour' }],
						instructions: [{ id: 'instruction-1', content: 'Knead.' }],
					}}
				/>
			),
		},
	])
	render(
		<TooltipProvider>
			<Stub />
		</TooltipProvider>,
	)
	fireEvent.click(screen.getByText('Details', { exact: true }))

	expect(
		screen.getByRole('spinbutton', { name: 'Active time (min)' }),
	).toHaveValue(25)
	expect(
		screen.getByRole('spinbutton', { name: 'Total time (min)' }),
	).toHaveValue(180)
	expect(
		screen.getByRole('spinbutton', { name: 'Amount this Recipe makes' }),
	).toHaveValue(2.5)
	expect(
		screen.getByRole('combobox', { name: 'What this Recipe makes' }),
	).toHaveValue('large braided loaves')
})

test('invalid optional details reopen and focus the field before saving', async () => {
	const user = userEvent.setup()
	const save = vi.fn(() => null)
	const Stub = createRoutesStub([
		{
			path: '/',
			action: save,
			// Save lives in the nav bar, outside the form, as in the app.
			Component: () => (
				<>
					<button type="submit" form={RECIPE_FORM_ID}>
						Save
					</button>
					<RecipeForm />
				</>
			),
		},
	])
	render(
		<TooltipProvider>
			<Stub />
		</TooltipProvider>,
	)
	await user.type(screen.getByRole('textbox', { name: 'Title' }), 'Pasta')
	await user.type(screen.getByPlaceholderText('Ingredient name'), 'pasta')
	await user.type(screen.getByPlaceholderText('Step 1'), 'Boil.')
	const details = screen.getByText('Details', { exact: true })
	await user.click(details)
	const source = screen.getByRole('textbox', { name: 'Source URL' })
	await user.type(source, 'not a URL')
	await user.click(details)
	expect(source).not.toBeVisible()
	await user.click(screen.getByRole('button', { name: 'Save' }))
	await waitFor(() => expect(source).toBeVisible())
	expect(source).toHaveFocus()
	expect(source).toHaveAttribute('aria-invalid', 'true')
	expect(save).not.toHaveBeenCalled()
	await user.clear(source)
	await user.type(source, 'https://example.test/pasta')
	await user.click(details)
	await user.click(screen.getByRole('button', { name: 'Save' }))
	await waitFor(() => expect(save).toHaveBeenCalledOnce())
})

/** Picks a photo, saves, and waits for the server's refusal of it. */
async function saveRefusedPhoto(photoRefusal: string | undefined) {
	const user = userEvent.setup()
	const Stub = createRoutesStub([
		{
			path: '/',
			action: () => ({
				result: {
					status: 'error',
					initialValue: {},
					error: { image: ['That photo didn’t go through.'] },
				},
				photoRefusal,
			}),
			Component: () => (
				<>
					<button type="submit" form={RECIPE_FORM_ID}>
						Save
					</button>
					<RecipeForm />
				</>
			),
		},
	])
	const { container } = render(
		<TooltipProvider>
			<Stub />
		</TooltipProvider>,
	)
	await user.type(screen.getByRole('textbox', { name: 'Title' }), 'Pasta')
	await user.type(screen.getByPlaceholderText('Ingredient name'), 'pasta')
	await user.type(screen.getByPlaceholderText('Step 1'), 'Boil.')
	const input = container.querySelector<HTMLInputElement>(
		'input[type="file"][name="image"]',
	)!
	await user.upload(
		input,
		new File(['jpeg bytes'], 'pasta.jpg', { type: 'image/jpeg' }),
	)
	await screen.findByRole('img', { name: 'Recipe preview' })
	await user.click(screen.getByRole('button', { name: 'Save' }))
	await screen.findByText('That photo didn’t go through.')
	return input
}

// A refused photo comes off the input, so the next Save goes through without
// it. The upload parser's size stop replies with no reason at all.
test.each([
	['it can’t use', 'unusable'],
	['that is too big', 'too-big'],
	['the upload parser stopped at for size', undefined],
])('clears a photo the server refused as one %s', async (_, photoRefusal) => {
	const input = await saveRefusedPhoto(photoRefusal)
	await waitFor(() => expect(input.files).toHaveLength(0))
	expect(screen.queryByRole('img', { name: 'Recipe preview' })).toBeNull()
})

test('keeps a photo the server had no turn to check', async () => {
	const input = await saveRefusedPhoto('busy')
	expect(input.files).toHaveLength(1)
	expect(
		screen.getByRole('img', { name: 'Recipe preview' }),
	).toBeInTheDocument()
})

test('Remove photo clears the saved preview and posts removePhoto=true; picking a new photo clears the flag', async () => {
	const user = userEvent.setup()
	const Stub = createRoutesStub([
		{
			path: '/',
			Component: () => (
				<RecipeForm
					recipe={{
						id: 'recipe-1',
						title: 'Braided loaf',
						image: { objectKey: 'users/u1/recipes/r1/images/old.jpg' },
						ingredients: [{ id: 'i1', name: 'flour' }],
						instructions: [{ id: 's1', content: 'Knead.' }],
					}}
				/>
			),
		},
	])
	const { container } = render(
		<TooltipProvider>
			<Stub />
		</TooltipProvider>,
	)
	const removeInput = container.querySelector<HTMLInputElement>(
		'input[name="removePhoto"]',
	)!
	expect(removeInput).toHaveValue('')
	await user.click(screen.getByText('Photo', { exact: true }))
	expect(screen.getByRole('img', { name: 'Recipe preview' })).toBeVisible()
	expect(screen.getByRole('button', { name: 'Change photo' })).toBeVisible()

	await user.click(screen.getByRole('button', { name: 'Remove photo' }))
	expect(screen.queryByRole('img', { name: 'Recipe preview' })).toBeNull()
	expect(screen.getByRole('button', { name: 'Choose photo' })).toBeVisible()
	expect(removeInput).toHaveValue('true')

	const fileInput = container.querySelector<HTMLInputElement>(
		'input[type="file"][name="image"]',
	)!
	await user.upload(
		fileInput,
		new File(['jpeg bytes'], 'new.jpg', { type: 'image/jpeg' }),
	)
	await screen.findByRole('img', { name: 'Recipe preview' })
	expect(removeInput).toHaveValue('')
})

test('Classification summary reflects live selections including custom values', async () => {
	const user = userEvent.setup()
	const Stub = createRoutesStub([
		{
			path: '/',
			Component: () => (
				<RecipeForm
					metadataOptions={[
						{
							id: 'c1',
							dimension: 'cuisine',
							name: 'Italian',
							nameKey: 'italian',
						},
						{
							id: 'c2',
							dimension: 'course',
							name: 'Dinner',
							nameKey: 'dinner',
						},
					]}
					recipe={{
						id: 'recipe-1',
						title: 'Pasta',
						metadataValueIds: ['c1'],
						ingredients: [{ id: 'i1', name: 'pasta' }],
						instructions: [{ id: 's1', content: 'Boil.' }],
					}}
				/>
			),
		},
	])
	render(
		<TooltipProvider>
			<Stub />
		</TooltipProvider>,
	)
	const summary = screen.getByText('Classification').closest('summary')!
	expect(summary).toHaveTextContent('1 selected')

	await user.click(summary)
	await user.click(screen.getByRole('button', { name: 'Dinner' }))
	expect(summary).toHaveTextContent('2 selected')

	await user.click(screen.getByRole('button', { name: 'Italian' }))
	await user.click(screen.getByRole('button', { name: 'Dinner' }))
	expect(summary).toHaveTextContent('Optional')
})

test('Details summary shows factual info when populated and Optional when empty; To try checkbox is removed', () => {
	const StubPopulated = createRoutesStub([
		{
			path: '/',
			Component: () => (
				<RecipeForm
					recipe={{
						id: 'recipe-1',
						title: 'Soup',
						totalTime: 45,
						sourceUrl: 'https://example.com/soup',
						notes: 'Needs extra salt',
						ingredients: [{ id: 'i1', name: 'water' }],
						instructions: [{ id: 's1', content: 'Boil.' }],
					}}
				/>
			),
		},
	])
	const { unmount } = render(
		<TooltipProvider>
			<StubPopulated />
		</TooltipProvider>,
	)
	expect(screen.queryByLabelText('To try')).toBeNull()
	const details = screen.getByText('Details').closest('summary')!
	expect(details).toHaveTextContent('45 min')
	expect(details).toHaveTextContent('Source')
	expect(details).toHaveTextContent('Notes')
	expect(details).not.toHaveTextContent('Optional')
	unmount()

	const StubEmpty = createRoutesStub([
		{
			path: '/',
			Component: () => <RecipeForm />,
		},
	])
	render(
		<TooltipProvider>
			<StubEmpty />
		</TooltipProvider>,
	)
	expect(screen.getByText('Details').closest('summary')).toHaveTextContent(
		'Optional',
	)
})

test('Add ingredient, Add heading, and Add step auto-focus the newly appended input', async () => {
	const user = userEvent.setup()
	const Stub = createRoutesStub([
		{
			path: '/',
			Component: () => <RecipeForm />,
		},
	])
	render(
		<TooltipProvider>
			<Stub />
		</TooltipProvider>,
	)

	await user.click(screen.getByRole('button', { name: 'Add ingredient' }))
	expect(
		screen.getByRole('textbox', { name: 'Ingredient 2 name' }),
	).toHaveFocus()

	await user.click(screen.getByRole('button', { name: 'Add heading' }))
	expect(screen.getByRole('textbox', { name: 'Section heading' })).toHaveFocus()

	await user.click(screen.getByRole('button', { name: 'Add step' }))
	expect(screen.getByRole('textbox', { name: 'Step 2' })).toHaveFocus()
})

test('Remove photo aborts or ignores an in-flight FileReader preview read', async () => {
	const user = userEvent.setup()
	const originalFileReader = globalThis.FileReader
	let pendingReader: {
		onload: ((event: ProgressEvent<FileReader>) => void) | null
		onerror: ((event: ProgressEvent<FileReader>) => void) | null
		aborted: boolean
		result: string | null
		readAsDataURL: () => void
		abort: () => void
	} | null = null
	class DeferredFileReader {
		onload: ((event: ProgressEvent<FileReader>) => void) | null = null
		onerror: ((event: ProgressEvent<FileReader>) => void) | null = null
		result: string | null = 'data:image/jpeg;base64,ZmFrZQ=='
		aborted = false
		constructor() {
			const reader = {
				get onload() {
					return selfOnload()
				},
				set onload(fn) {
					setSelfOnload(fn)
				},
				get onerror() {
					return selfOnerror()
				},
				set onerror(fn) {
					setSelfOnerror(fn)
				},
				get aborted() {
					return selfAborted()
				},
				result: 'data:image/jpeg;base64,ZmFrZQ==',
				readAsDataURL: () => {},
				abort: () => {},
			}
			const selfOnload = () => this.onload
			const setSelfOnload = (
				fn: ((event: ProgressEvent<FileReader>) => void) | null,
			) => {
				this.onload = fn
			}
			const selfOnerror = () => this.onerror
			const setSelfOnerror = (
				fn: ((event: ProgressEvent<FileReader>) => void) | null,
			) => {
				this.onerror = fn
			}
			const selfAborted = () => this.aborted
			pendingReader = reader
		}
		readAsDataURL() {}
		abort() {
			this.aborted = true
		}
	}
	vi.stubGlobal('FileReader', DeferredFileReader)
	try {
		const Stub = createRoutesStub([
			{
				path: '/',
				Component: () => (
					<RecipeForm
						recipe={{
							id: 'recipe-1',
							title: 'Braided loaf',
							image: { objectKey: 'users/u1/recipes/r1/images/old.jpg' },
							ingredients: [{ id: 'i1', name: 'flour' }],
							instructions: [{ id: 's1', content: 'Knead.' }],
						}}
					/>
				),
			},
		])
		const { container } = render(
			<TooltipProvider>
				<Stub />
			</TooltipProvider>,
		)
		await user.click(screen.getByText('Photo', { exact: true }))
		const fileInput = container.querySelector<HTMLInputElement>(
			'input[type="file"][name="image"]',
		)!
		await user.upload(
			fileInput,
			new File(['jpeg bytes'], 'new.jpg', { type: 'image/jpeg' }),
		)
		await waitFor(() => expect(pendingReader).not.toBeNull())

		await user.click(screen.getByRole('button', { name: 'Remove photo' }))
		expect(pendingReader!.aborted).toBe(true)

		// Even if the stale onload fires afterwards, it must not restore the preview.
		pendingReader!.onload?.({
			target: { result: 'data:image/jpeg;base64,ZmFrZQ==' },
		} as unknown as ProgressEvent<FileReader>)
		expect(screen.queryByRole('img', { name: 'Recipe preview' })).toBeNull()
		expect(
			container.querySelector<HTMLInputElement>('input[name="removePhoto"]')!,
		).toHaveValue('true')
	} finally {
		vi.stubGlobal('FileReader', originalFileReader)
	}
})

test('RecipeForm exposes Save to try switch synced to hidden inputs', async () => {
	const user = userEvent.setup()
	const Stub = createRoutesStub([
		{
			path: '/',
			Component: () => (
				<RecipeForm
					recipe={{
						id: 'recipe-1',
						title: 'Lemon Pasta',
						toTry: true,
						ingredients: [{ id: 'i1', name: 'pasta' }],
						instructions: [{ id: 's1', content: 'Boil.' }],
					}}
				/>
			),
		},
	])
	const { container } = render(
		<TooltipProvider>
			<Stub />
		</TooltipProvider>,
	)
	const toggle = screen.getByRole('switch', { name: /Save to try/i })
	expect(toggle).toHaveAttribute('aria-checked', 'true')
	expect(
		container.querySelector<HTMLInputElement>('input[name="toTryField"]'),
	).toHaveValue('1')
	expect(
		container.querySelector<HTMLInputElement>('input[name="toTry"]'),
	).toHaveValue('true')

	await user.click(toggle)
	expect(toggle).toHaveAttribute('aria-checked', 'false')
	expect(
		container.querySelector<HTMLInputElement>('input[name="toTry"]'),
	).toHaveValue('false')
})
