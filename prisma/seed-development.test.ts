/**
 * `prisma db seed` gives a fresh clone two people to log in as: the owner of
 * the sample Household, and a second user with an empty Household of their
 * own for trying invites and joins.
 */
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import { verifyUserPassword } from '#app/utils/auth.server.ts'
import { prisma } from '#app/utils/db.server.ts'
import { DEMO_TEMPLATE_EMAIL_DOMAIN } from '#app/utils/demo.server.ts'
import { SAMPLE_HOUSEHOLD } from '#app/utils/sample-household-data.ts'
import { getUserTier } from '#app/utils/subscription.server.ts'
import { seedInfrastructure } from './seed-infrastructure.ts'
import {
	SAMPLE_PASSWORD,
	SAMPLE_OWNER,
	SECOND_USER,
	seedDevelopment,
} from './seed-development.ts'
import { writeTinyDemoPhotos } from '#tests/demo-photos.ts'
import '#tests/setup/db-setup.ts'
import '#tests/setup/mocks-setup.ts'

const TODAY = '2026-11-26'
let demoPhotoDir: string

beforeAll(async () => {
	demoPhotoDir = await fs.mkdtemp(path.join(os.tmpdir(), 'seed-demo-photos-'))
	await writeTinyDemoPhotos(demoPhotoDir)
})

afterEach(async () => {
	// The template's photos, uploaded to the mock bucket.
	const owners = await prisma.user.findMany({
		where: { email: { endsWith: `@${DEMO_TEMPLATE_EMAIL_DOMAIN}` } },
		select: { id: true },
	})
	for (const owner of owners) {
		await fs.rm(
			path.join(process.cwd(), 'tests/fixtures/uploaded/users', owner.id),
			{ recursive: true, force: true },
		)
	}
})

afterAll(async () => {
	await fs.rm(demoPhotoDir, { recursive: true, force: true })
})

// A seed commits about 120 write transactions, because every Recipe, Meal and
// Shopping add goes through the app's own writer, each in a transaction of its
// own. Here that takes under a second, but every commit waits on the disk. On
// a CI runner with a busy disk, a seed was still planning the week, about two
// thirds of the way through, after 8.6 s. Here, with four other processes
// flushing the disk nonstop, a test that seeds takes 21 to 24 s. So the tests
// that seed get the same 30 s as the other tests that fill a Household.
async function seed() {
	await seedInfrastructure()
	await seedDevelopment(prisma, { today: TODAY, demoPhotoDir })
}

async function membership(username: string) {
	const user = await prisma.user.findUniqueOrThrow({
		where: { username },
		select: {
			roles: { select: { name: true }, orderBy: { name: 'asc' } },
			householdMembers: {
				select: {
					role: true,
					household: { select: { id: true, _count: true } },
				},
			},
		},
	})
	return user
}

test('the README’s logins work, and the owner is an admin on Pro', async () => {
	await seed()
	const readme = await fs.readFile('README.md', 'utf8')

	for (const person of [SAMPLE_OWNER, SECOND_USER]) {
		expect(readme).toContain(`\`${person.username}\``)
		expect(
			await verifyUserPassword({ username: person.username }, SAMPLE_PASSWORD),
		).not.toBeNull()
	}
	expect(readme).toContain(`\`${SAMPLE_PASSWORD}\``)

	const owner = await membership(SAMPLE_OWNER.username)
	expect(owner.roles.map((role) => role.name)).toEqual(['admin', 'user'])
	const ownerRow = await prisma.user.findUniqueOrThrow({
		where: { username: SAMPLE_OWNER.username },
	})
	expect((await getUserTier(ownerRow.id)).tier).toBe('pro')
	expect(owner.householdMembers).toHaveLength(1)
	expect(owner.householdMembers[0]!.role).toBe('owner')
	expect(owner.householdMembers[0]!.household._count.recipes).toBe(
		SAMPLE_HOUSEHOLD.recipes.length,
	)

	const second = await membership(SECOND_USER.username)
	expect(second.roles.map((role) => role.name)).toEqual(['user'])
	expect(second.householdMembers).toHaveLength(1)
	expect(second.householdMembers[0]!.role).toBe('owner')
	expect(second.householdMembers[0]!.household.id).not.toBe(
		owner.householdMembers[0]!.household.id,
	)
	expect(second.householdMembers[0]!.household._count).toMatchObject({
		recipes: 0,
		mealPlans: 0,
		shoppingLists: 0,
		householdIngredients: 0,
	})
}, 30_000)

// The seed builds the demo template, so the demo works locally before the
// server's first maintenance run.
test('seeding twice keeps one of each user, Household and Recipe, and one demo template', async () => {
	await seed()
	const template = await prisma.demoTemplate.findUniqueOrThrow({
		where: { id: 'current' },
	})
	await seed()

	expect(
		await prisma.demoTemplate.findUniqueOrThrow({ where: { id: 'current' } }),
	).toEqual(template)
	// Sam, Robin and the template's owner.
	expect(await prisma.user.count()).toBe(3)
	expect(await prisma.household.count()).toBe(3)
	expect(await prisma.householdMember.count()).toBe(3)
	expect(await prisma.subscription.count()).toBe(2)
	const samples = SAMPLE_HOUSEHOLD.recipes.length
	expect(await prisma.recipe.count()).toBe(samples * 2)
	expect(
		await prisma.recipe.count({ where: { householdId: template.householdId } }),
	).toBe(samples)
	expect(await prisma.meal.count()).toBe(SAMPLE_HOUSEHOLD.plan.length)
	expect(
		await prisma.menu.findMany({ select: { title: true, householdId: true } }),
	).toEqual([
		{
			title: SAMPLE_HOUSEHOLD.menus[0]!.title,
			householdId: (await membership(SAMPLE_OWNER.username))
				.householdMembers[0]!.household.id,
		},
	])
}, 30_000)

// The README is public, so a production seed would make an admin anyone can
// log in as.
test('it refuses to run in production or on Fly, and writes nothing', async () => {
	await seedInfrastructure()
	for (const [name, value] of [
		['NODE_ENV', 'production'],
		['FLY', 'true'],
	] as const) {
		vi.stubEnv(name, value)
		try {
			await expect(seedDevelopment(prisma, { today: TODAY })).rejects.toThrow(
				/local database/,
			)
		} finally {
			vi.unstubAllEnvs()
		}
	}
	expect(await prisma.user.count()).toBe(0)
	expect(await prisma.household.count()).toBe(0)
})

// Picking the owner's oldest membership would fill a Household they joined.
test('a second seed fills the Household the owner owns, not one they joined', async () => {
	await seed()
	const robin = await membership(SECOND_USER.username)
	const robinsHousehold = robin.householdMembers[0]!.household.id
	const sam = await prisma.user.findUniqueOrThrow({
		where: { username: SAMPLE_OWNER.username },
	})
	// Joined before Sam's own membership, so it is Sam's oldest.
	await prisma.householdMember.create({
		data: {
			userId: sam.id,
			householdId: robinsHousehold,
			role: 'member',
			createdAt: new Date('2020-01-01'),
		},
	})

	await seed()

	const counts = await prisma.household.findUniqueOrThrow({
		where: { id: robinsHousehold },
		select: { _count: true },
	})
	expect(counts._count).toMatchObject({
		recipes: 0,
		mealPlans: 0,
		householdIngredients: 0,
	})
	expect(await prisma.recipe.count({ where: { userId: sam.id } })).toBe(
		SAMPLE_HOUSEHOLD.recipes.length,
	)
}, 30_000)
