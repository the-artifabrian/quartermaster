import { getSessionExpirationDate } from '#app/utils/auth.server.ts'
import { prisma } from '#app/utils/db.server.ts'
import { expect, hydrated, test } from '#tests/playwright-utils.ts'

// A 390px layout beside the test browser's 15px scrollbar.
test.use({ viewport: { width: 405, height: 844 }, hasTouch: true })

test('Delete my account has its box to itself unless another device is logged in, and logging that one out says so', async ({
	page,
	login,
}) => {
	const user = await login()
	await page.goto('/settings/profile')
	const deleteAccount = page.getByRole('button', { name: 'Delete my account' })
	await hydrated(deleteAccount)
	const rowsInBox = () =>
		deleteAccount.evaluate(
			(button) => button.closest('.divide-y')!.children.length,
		)
	expect(await rowsInBox()).toBe(1)

	await prisma.session.create({
		data: { expirationDate: getSessionExpirationDate(), userId: user.id },
	})
	await page.reload()
	await hydrated(deleteAccount)
	expect(await rowsInBox()).toBe(2)
	const logOutOthers = page.getByRole('button', {
		name: /^Log out of 1 other session/,
	})
	await expect(logOutOthers).toBeVisible()

	await logOutOthers.click()
	const sheet = page.getByRole('dialog')
	await sheet.getByRole('button', { name: 'Log out', exact: true }).click()
	await expect(sheet).toBeHidden()
	await expect(
		page.getByText('Logged out of other sessions.', { exact: true }),
	).toBeVisible()
	await expect(logOutOthers).toHaveCount(0)
	expect(await rowsInBox()).toBe(1)
	expect(await prisma.session.count({ where: { userId: user.id } })).toBe(1)
})
