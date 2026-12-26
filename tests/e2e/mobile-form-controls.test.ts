import { type Locator, type Page } from '@playwright/test'
import { prisma } from '#app/utils/db.server.ts'
import { expect, test } from '#tests/playwright-utils.ts'

const PHONE_VIEWPORT = { width: 390, height: 844 }

async function auditMobileEditableControls(page: Page) {
	// A role query cannot enumerate every native editable control for this
	// computed-style audit, especially controls without an accessible name.
	// eslint-disable-next-line playwright/no-raw-locators
	return page.locator('input, textarea, select').evaluateAll((elements) =>
		elements.flatMap((element) => {
			const textInputTypes = new Set([
				'text',
				'search',
				'email',
				'password',
				'tel',
				'url',
				'number',
				'date',
				'datetime-local',
				'month',
				'time',
				'week',
				'file',
			])
			const isEditable =
				element instanceof HTMLSelectElement ||
				element instanceof HTMLTextAreaElement ||
				(element instanceof HTMLInputElement &&
					textInputTypes.has(element.type))
			if (!isEditable || !element.matches(':enabled')) return []
			if (
				(element instanceof HTMLInputElement ||
					element instanceof HTMLTextAreaElement) &&
				element.readOnly
			) {
				return []
			}

			const style = getComputedStyle(element)
			const rect = element.getBoundingClientRect()
			if (
				style.display === 'none' ||
				style.visibility === 'hidden' ||
				rect.width === 0 ||
				rect.height === 0
			) {
				return []
			}

			return [
				{
					control: [
						element.tagName.toLowerCase(),
						element.id ? `#${element.id}` : '',
						element.getAttribute('name')
							? `[name="${element.getAttribute('name')}"]`
							: '',
						element.getAttribute('placeholder')
							? `[placeholder="${element.getAttribute('placeholder')}"]`
							: '',
					].join(''),
					fontSize: Number.parseFloat(style.fontSize),
					left: rect.left,
					right: rect.right,
				},
			]
		}),
	)
}

async function expectMobileEditableControlsToBeSafe(page: Page) {
	// Controls that a tap reveals can arrive a frame after the tap resolves, so
	// poll for the audit instead of sampling the page once.
	let audit: Awaited<ReturnType<typeof auditMobileEditableControls>> = []
	await expect
		.poll(async () => {
			audit = await auditMobileEditableControls(page)
			return audit.length
		})
		.toBeGreaterThan(0)

	const viewportWidth = page.viewportSize()?.width
	expect(viewportWidth).toBeDefined()
	expect(
		audit.filter(
			(control) =>
				control.fontSize < 16 ||
				control.left < -0.5 ||
				control.right > viewportWidth! + 0.5,
		),
	).toEqual([])
	expect(
		await page.evaluate(
			() => document.documentElement.scrollWidth <= window.innerWidth,
		),
	).toBe(true)
}

async function expectFocusKeepsActionReachable(
	page: Page,
	control: Locator,
	action: Locator,
) {
	await control.focus()
	await expect(control).toBeFocused()
	await expect(action).toBeVisible()

	const actionBox = await action.boundingBox()
	expect(actionBox).not.toBeNull()
	const visualViewport = await page.evaluate(() => ({
		left: window.visualViewport?.offsetLeft ?? 0,
		width: window.visualViewport?.width ?? window.innerWidth,
		scale: window.visualViewport?.scale ?? 1,
	}))
	// Chromium makes this deterministic layout evidence; iOS alone can confirm
	// whether the operating system refrains from magnifying a focused control.
	expect(visualViewport.scale).toBe(1)
	expect(actionBox!.x).toBeGreaterThanOrEqual(visualViewport.left)
	expect(actionBox!.x + actionBox!.width).toBeLessThanOrEqual(
		visualViewport.left + visualViewport.width,
	)
}

async function seedHousehold({
	id: userId,
	householdId,
}: {
	id: string
	householdId: string
}) {
	await prisma.householdIngredient.create({
		data: {
			householdId,
			displayName: 'Milk',
			canonicalKey: 'milk',
			isStaple: true,
		},
	})
	await prisma.shoppingList.create({
		data: { userId, householdId },
	})
	const longCourse = await prisma.recipeMetadataValue.create({
		data: {
			householdId,
			dimension: 'course',
			name: 'Holiday / Special Occasion Mains',
			nameKey: 'holiday-special-occasion-mains',
			sortOrder: 0,
		},
	})
	const summerSeason = await prisma.recipeMetadataValue.create({
		data: {
			householdId,
			dimension: 'season',
			name: 'Late Autumn Harvest',
			nameKey: 'late-autumn-harvest',
			sortOrder: 0,
		},
	})
	await prisma.recipe.create({
		data: {
			title: 'Mobile Test Recipe',
			userId,
			householdId,
			metadataAssignments: {
				create: [{ valueId: longCourse.id }, { valueId: summerSeason.id }],
			},
		},
	})
}

test('mobile Shopping add controls stay zoom-safe and keep Add reachable', async ({
	page,
	login,
}) => {
	const user = await login()
	await seedHousehold(user)
	await page.setViewportSize(PHONE_VIEWPORT)
	await page.goto('/shopping')
	await page.getByRole('button', { name: 'Add an item' }).click()

	const item = page.getByPlaceholder('Add an item…').filter({ visible: true })
	const add = page.getByRole('button', { name: 'Add to Next shop' })
	await expectFocusKeepsActionReachable(page, item, add)
	await page.getByRole('button', { name: '+ Qty & unit' }).click()

	const quantity = page.getByPlaceholder('Qty').filter({ visible: true })
	const unit = page.getByPlaceholder('Unit').filter({ visible: true })
	for (const control of [item, quantity, unit]) {
		await expectFocusKeepsActionReachable(page, control, add)
	}
	await expectMobileEditableControlsToBeSafe(page)

	await item.fill('Apples')
	await quantity.fill('2')
	await unit.fill('kg')
	const addResponse = page.waitForResponse(
		(response) =>
			response.request().method() === 'POST' &&
			response.url().includes('/shopping') &&
			response.request().postData()?.includes('intent=add') === true,
	)
	await add.click()
	expect((await addResponse).ok()).toBe(true)
	await expect(page.getByText('Apples', { exact: true })).toBeVisible()
	await expect
		.poll(() =>
			prisma.shoppingListItem.findFirst({
				where: { name: 'Apples', list: { householdId: user.householdId } },
				select: { name: true, quantity: true, unit: true },
			}),
		)
		.toEqual({ name: 'Apples', quantity: '2', unit: 'kg' })
})

test('mobile auth, Recipes, Staples, Plan, and settings controls are zoom-safe', async ({
	page,
	login,
}) => {
	await page.setViewportSize(PHONE_VIEWPORT)
	await page.goto('/login')
	await expectMobileEditableControlsToBeSafe(page)

	await seedHousehold(await login())

	await page.goto('/settings/profile/edit')
	await expectMobileEditableControlsToBeSafe(page)

	await page.goto('/recipes')
	await page.getByRole('button', { name: 'Toggle filters' }).click()
	await expectMobileEditableControlsToBeSafe(page)

	await page.goto('/recipes/import')
	await expectMobileEditableControlsToBeSafe(page)
	await page.getByRole('tab', { name: 'From text' }).click()
	await expectMobileEditableControlsToBeSafe(page)
	await page.getByRole('tab', { name: 'From image' }).click()
	await expectMobileEditableControlsToBeSafe(page)

	await page.goto('/recipes/new')
	await expectMobileEditableControlsToBeSafe(page)

	await page.goto('/staples')
	// Staples has no editable control of its own until the add form opens.
	await page.getByRole('button', { name: 'Add Staple' }).click()
	await expectMobileEditableControlsToBeSafe(page)

	await page.goto('/settings/profile/import')
	await expectMobileEditableControlsToBeSafe(page)

	await page.goto('/plan')
	await page
		.getByRole('button', { name: /Add Meal to/ })
		.filter({ visible: true })
		.first()
		.click()
	await expectMobileEditableControlsToBeSafe(page)
	await page
		.getByRole('dialog', { name: 'Add Meal' })
		.getByRole('button', { name: /^Toggle filters/ })
		.click()
	await expect(
		page.getByRole('combobox', { name: 'Filter by course' }),
	).toBeVisible()
	await expect(
		page.getByRole('combobox', { name: 'Filter by season' }),
	).toBeVisible()
	await expectMobileEditableControlsToBeSafe(page)
})

test('the mobile size adjustment ends below md without restricting user zoom', async ({
	page,
	login,
}) => {
	await seedHousehold(await login())

	await page.setViewportSize({ width: 767, height: 844 })
	await page.goto('/recipes')
	await page.getByRole('button', { name: 'Toggle filters' }).click()
	await expect(
		page.getByRole('searchbox', { name: 'Search by name or ingredient' }),
	).toHaveCSS('font-size', '16px')
	await expect(page.getByRole('combobox', { name: 'Sort Recipes' })).toHaveCSS(
		'font-size',
		'16px',
	)

	// A field's own text is 16px at every width; the sort chip's 14px shows the
	// phone rule has ended.
	await page.setViewportSize({ width: 768, height: 844 })
	await expect(
		page.getByRole('searchbox', { name: 'Search by name or ingredient' }),
	).toHaveCSS('font-size', '16px')
	await expect(page.getByRole('combobox', { name: 'Sort Recipes' })).toHaveCSS(
		'font-size',
		'14px',
	)

	// Metadata has no accessibility role, so a raw locator is appropriate here.
	// eslint-disable-next-line playwright/no-raw-locators
	const viewportContent = await page
		.locator('meta[name="viewport"]')
		.getAttribute('content')
	expect(viewportContent).toContain('width=device-width')
	expect(viewportContent).not.toMatch(/maximum-scale|user-scalable\s*=\s*no/i)
})
