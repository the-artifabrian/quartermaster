// Seeding and reading Shopping rows, for the phone and desktop flows.
import { type Page, type Response } from '@playwright/test'
import { prisma } from '#app/utils/db.server.ts'
import { expect } from '#tests/playwright-utils.ts'

export type Seed = {
	name: string
	checked?: boolean
	quantity?: string
	horizon?: 'next' | 'later'
}

export async function seed(
	user: { id: string; householdId: string },
	items: Seed[],
) {
	await prisma.subscription.create({ data: { userId: user.id, tier: 'pro' } })
	await prisma.shoppingList.create({
		data: {
			userId: user.id,
			householdId: user.householdId,
			items: { create: items },
		},
	})
}

export const row = (page: Page, name: string) =>
	page.getByRole('group', { name: `${name} shopping item` })

/** Next shop's rows in a group, each wrapped in its fold. */
export const groupRows = (page: Page, which: 'to-buy' | 'checked') =>
	page.locator(
		`[data-testid="next-shopping-items"] [data-row-collapse][data-shopping-group="${which}"]`,
	)

/** The rows showing in a group, top to bottom; folded rows don't count. */
export async function namesIn(page: Page, which: 'to-buy' | 'checked') {
	return groupRows(page, which).evaluateAll((wrappers) =>
		wrappers
			.filter((wrapper) => !wrapper.hasAttribute('data-hidden'))
			.map((wrapper) =>
				wrapper
					.querySelector('[aria-label$=" shopping item"]')!
					.getAttribute('aria-label')!
					.replace(/ shopping item$/, ''),
			),
	)
}

/** The fold wrapper of a row in a group, found even while it is shut. */
export const wrapperIn = (
	page: Page,
	which: 'to-buy' | 'checked',
	name: string,
) =>
	groupRows(page, which).filter({
		has: page.locator(`[aria-label="${name} shopping item"]`),
	})

export const isCheckWrite = (response: Response) =>
	response.url().includes('/resources/shopping-check') &&
	response.request().method() === 'POST'

/** Stops the page's clock, so a row's half second lasts until we move it on. */
export async function pauseClock(page: Page) {
	const now = await page.evaluate(() => Date.now())
	await page.clock.pauseAt(now + 1000)
}

/** Moves the paused clock on a little at a time until `names` holds. */
export async function advanceUntil(
	page: Page,
	which: 'to-buy' | 'checked',
	names: string[],
) {
	await expect
		.poll(
			async () => {
				await page.clock.runFor(100)
				return namesIn(page, which)
			},
			{ intervals: [50] },
		)
		.toEqual(names)
}

export async function savedChecks(householdId: string) {
	const items = await prisma.shoppingListItem.findMany({
		where: { list: { householdId } },
		select: { name: true, checked: true },
		orderBy: { name: 'asc' },
	})
	return Object.fromEntries(items.map((item) => [item.name, item.checked]))
}
