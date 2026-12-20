import { type Locator, type Page } from '@playwright/test'
import { prisma } from '#app/utils/db.server.ts'
import { readEmail } from '#tests/mocks/utils.ts'
import {
	createUser,
	expect,
	hydrated,
	test,
	waitFor,
} from '#tests/playwright-utils.ts'

// A 390px layout beside the test browser's 15px scrollbar.
test.use({ viewport: { width: 405, height: 844 }, hasTouch: true })

const box = async (locator: Locator) => (await locator.boundingBox())!
const fontsReady = (page: Page) => page.evaluate(() => document.fonts.ready)

const TOTP = {
	secret: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP',
	algorithm: 'SHA-1',
	digits: 6,
	period: 30,
	charSet: '0123456789',
}

function extractUrl(text: string) {
	return text.match(/https?:\/\/[^\s$.?#].[^\s]*/)?.[0]
}

test('a long username in the logged-in answer breaks inside a 320px column', async ({
	page,
	login,
}) => {
	const email = createUser().email.toLowerCase()
	try {
		await page.goto('/signup')
		const emailMe = page.getByRole('button', { name: 'Email me a code' })
		await hydrated(emailMe)
		await page.getByLabel('Email').fill(email)
		await emailMe.click()
		await expect(page).toHaveURL(/\/verify/)
		const message = await waitFor(() => readEmail(email), { timeout: 10_000 })
		// The longest username, in capitals, the widest letters.
		const username = 'W'.repeat(20)
		await login({ username })
		await page.setViewportSize({ width: 335, height: 844 })
		await page.goto(extractUrl(message.text)!)
		const submit = page
			.getByRole('main')
			.getByRole('button', { name: 'Submit' })
		await hydrated(submit)
		await submit.click()
		const title = page.getByRole('heading', {
			level: 1,
			name: `You’re logged in as ${username}`,
		})
		await expect(title).toBeVisible()
		await fontsReady(page)
		const main = await box(page.locator('#main-content'))
		const name = await box(title.getByText(username))
		expect(name.x + name.width).toBeLessThanOrEqual(main.x + main.width - 16)
	} finally {
		await prisma.emailCode.deleteMany({ where: { target: email } })
	}
})

test.describe('signed in, the code screen', () => {
	test('starts under the notice that asks for the code', async ({
		page,
		login,
	}) => {
		const user = await login()
		try {
			await prisma.verification.create({
				data: { ...TOTP, type: '2fa', target: user.id },
			})
			for (const width of [405, 335]) {
				await page.setViewportSize({ width, height: 844 })
				await page.goto('/settings/profile/two-factor/disable')
				await expect(page).toHaveURL(/\/verify\?/)
				const toast = page.locator('[data-sonner-toast]', {
					hasText: 'Confirm it’s you',
				})
				await expect(toast).toBeVisible()
				await fontsReady(page)
				const title = page.getByRole('heading', { level: 1 })
				// The notice slides in from above: wait until it stops moving.
				await expect(toast).toHaveAttribute('data-mounted', 'true')
				let lastTop = NaN
				await expect
					.poll(async () => {
						const top = (await box(toast)).y
						const settled = top === lastTop
						lastTop = top
						return settled
					})
					.toBe(true)
				const notice = await box(toast)
				expect((await box(title)).y).toBeGreaterThanOrEqual(
					notice.y + notice.height + 12,
				)
			}
		} finally {
			await prisma.verification.deleteMany({ where: { target: user.id } })
		}
	})
})

// A phone as the code field's library sees one: no scrollbar gutter, and a
// window no wider than the page.
test.describe('on a 320px phone', () => {
	test.use({
		viewport: { width: 320, height: 568 },
		isMobile: true,
		hasTouch: true,
	})

	test('the six boxes of a 2FA code fit the page', async ({
		page,
		insertNewUser,
	}) => {
		const password = 'signed-out-sizes-1'
		const user = await insertNewUser({ password })
		try {
			await prisma.verification.create({
				data: { ...TOTP, type: '2fa', target: user.id },
			})
			await page.goto('/login')
			const logIn = page.getByRole('button', { name: 'Log in', exact: true })
			await hydrated(logIn)
			await page.getByLabel('Username').fill(user.username)
			await page.getByLabel('Password').fill(password)
			await logIn.click()
			await expect(page).toHaveURL(/\/verify/)
			const slots = page.locator('[data-slot=input-otp-slot]')
			await expect(slots).toHaveCount(6)
			await fontsReady(page)

			const slot = await box(slots.first())
			expect(slot.height).toBe(44)
			expect(slot.width).toBe(44)
			expect(slot.x).toBe(
				(await box(page.getByRole('heading', { level: 1 }))).x,
			)
			// The last box ends inside the column.
			const last = await box(slots.last())
			expect(last.x + last.width).toBeLessThanOrEqual(320 - 16)
		} finally {
			await prisma.verification.deleteMany({ where: { target: user.id } })
		}
	})

	test('the six boxes of Settings’ two-factor setup fit the page', async ({
		page,
		login,
	}) => {
		const user = await login()
		try {
			await prisma.verification.create({
				data: { ...TOTP, type: '2fa-verify', target: user.id },
			})
			await page.goto('/settings/profile/two-factor/verify')
			const slots = page.locator('[data-slot=input-otp-slot]')
			await expect(slots).toHaveCount(6)
			await fontsReady(page)
			const slot = await box(slots.first())
			expect(slot.height).toBe(44)
			expect(slot.width).toBe(44)
			const last = await box(slots.last())
			expect(last.x + last.width).toBeLessThanOrEqual(320 - 16)
			expect(
				await page.evaluate(() => document.documentElement.scrollWidth),
			).toBe(320)
		} finally {
			await prisma.verification.deleteMany({ where: { target: user.id } })
		}
	})
})
