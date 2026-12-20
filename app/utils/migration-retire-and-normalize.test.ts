import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createClient } from '@libsql/client'
import { PrismaLibSql } from '@prisma/adapter-libsql'
import { expect, test } from 'vitest'
import { PrismaClient } from '#app/generated/prisma/client.ts'

const MIGRATIONS_DIR = path.resolve(process.cwd(), 'prisma/migrations')
const TARGET_MIGRATION =
	'20261220120000_retire_subscription_category_normalize_dates_indexes'

const DROPPED_INDEXES = [
	'HouseholdMember_householdId_idx',
	'ShoppingListItem_listId_idx',
	'Recipe_householdId_idx',
	'HouseholdEvent_householdId_userId_idx',
	'HouseholdEvent_householdId_type_createdAt_idx',
]

const ADDED_INDEXES = [
	'Ingredient_linkedRecipeId_idx',
	'HouseholdInvite_createdById_idx',
	'HouseholdEvent_userId_idx',
	'Session_expirationDate_idx',
	'Verification_expiresAt_idx',
	'EmailCode_expiresAt_idx',
	'UsageEvent_createdAt_idx',
]

const ISO_UTC_PLUS_ZERO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}\+00:00$/

async function listMigrationSqlFiles() {
	const entries = await fs.readdir(MIGRATIONS_DIR, { withFileTypes: true })
	return entries
		.filter((entry) => entry.isDirectory())
		.map((entry) => entry.name)
		.sort()
}

test('retire_subscription_category_normalize_dates_indexes migrates legacy rows safely without table rebuilds', async () => {
	const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'qm-migration-'))
	const dbPath = path.join(tempDir, 'rehearsal.db')
	const url = `file:${dbPath}`
	const client = createClient({ url })
	let prisma: PrismaClient | undefined

	try {
		const migrations = await listMigrationSqlFiles()
		const targetIndex = migrations.indexOf(TARGET_MIGRATION)
		expect(targetIndex).toBeGreaterThan(0)

		await client.execute('PRAGMA foreign_keys = ON;')
		for (const name of migrations.slice(0, targetIndex)) {
			const sql = await fs.readFile(
				path.join(MIGRATIONS_DIR, name, 'migration.sql'),
				'utf8',
			)
			await client.executeMultiple(sql)
		}

		// Seed legacy state before the target migration.
		const twinWeekMs = Date.UTC(2026, 11, 14) // 2026-12-14T00:00:00.000Z
		const twinWeekText = '2026-12-14T00:00:00.000+00:00'
		const twinIntMealDateMs = Date.UTC(2026, 11, 15)
		const twinTextMealDate = '2026-12-16T00:00:00.000+00:00'
		const soloWeekMs = Date.UTC(2026, 11, 21) // 2026-12-21T00:00:00.000Z
		const soloMealDateMs = Date.UTC(2026, 11, 22)
		const nowText = '2026-12-20T12:00:00.000+00:00'

		await client.batch(
			[
				{
					sql: `INSERT INTO "User" ("id", "email", "username", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?)`,
					args: ['user-1', 'user-1@example.test', 'user1', nowText, nowText],
				},
				{
					sql: `INSERT INTO "Household" ("id", "name", "createdAt", "updatedAt") VALUES (?, ?, ?, ?)`,
					args: ['hh-1', 'Test Household', nowText, nowText],
				},
				{
					sql: `INSERT INTO "Subscription" ("id", "tier", "userId", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?)`,
					args: ['sub-1', 'pro', 'user-1', nowText, nowText],
				},
				{
					sql: `INSERT INTO "ShoppingList" ("id", "name", "userId", "householdId", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?, ?)`,
					args: ['list-1', 'Shopping List', 'user-1', 'hh-1', nowText, nowText],
				},
				{
					sql: `INSERT INTO "ShoppingListItem" ("id", "name", "category", "checked", "source", "horizon", "listId", "createdAt") VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
					args: [
						'item-1',
						'Tomatoes',
						'produce',
						0,
						'manual',
						'next',
						'list-1',
						nowText,
					],
				},
				{
					sql: `INSERT INTO "MealPlan" ("id", "weekStart", "householdId", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?)`,
					args: ['plan-twin-int', twinWeekMs, 'hh-1', nowText, nowText],
				},
				{
					sql: `INSERT INTO "MealPlan" ("id", "weekStart", "householdId", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?)`,
					args: ['plan-twin-text', twinWeekText, 'hh-1', nowText, nowText],
				},
				{
					sql: `INSERT INTO "MealPlan" ("id", "weekStart", "householdId", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?)`,
					args: ['plan-solo-int', soloWeekMs, 'hh-1', nowText, nowText],
				},
				{
					sql: `INSERT INTO "Meal" ("id", "date", "order", "genericText", "completed", "createdAt", "updatedAt", "mealPlanId") VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
					args: [
						'meal-twin-int',
						twinIntMealDateMs,
						0,
						'Int twin meal',
						0,
						nowText,
						nowText,
						'plan-twin-int',
					],
				},
				{
					sql: `INSERT INTO "Meal" ("id", "date", "order", "genericText", "completed", "createdAt", "updatedAt", "mealPlanId") VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
					args: [
						'meal-twin-text',
						twinTextMealDate,
						0,
						'Text twin meal',
						0,
						nowText,
						nowText,
						'plan-twin-text',
					],
				},
				{
					sql: `INSERT INTO "Meal" ("id", "date", "order", "genericText", "completed", "createdAt", "updatedAt", "mealPlanId") VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
					args: [
						'meal-solo-int',
						soloMealDateMs,
						0,
						'Solo int meal',
						0,
						nowText,
						nowText,
						'plan-solo-int',
					],
				},
			],
			'write',
		)

		// Apply target migration.
		const targetSql = await fs.readFile(
			path.join(MIGRATIONS_DIR, TARGET_MIGRATION, 'migration.sql'),
			'utf8',
		)
		await client.executeMultiple(targetSql)

		// 1. Subscription table and its indexes are gone.
		const subObjects = await client.execute(
			`SELECT type, name FROM sqlite_master WHERE tbl_name = 'Subscription'`,
		)
		expect(subObjects.rows).toEqual([])

		// 2. ShoppingListItem has no category column.
		const itemCols = await client.execute(
			`PRAGMA table_info("ShoppingListItem")`,
		)
		expect(itemCols.rows.map((row) => row.name)).not.toContain('category')

		// 3. CHECK constraint and checkVersion trigger survived on ShoppingListItem.
		await expect(
			client.execute({
				sql: `INSERT INTO "ShoppingListItem" ("id", "name", "checked", "source", "horizon", "listId", "createdAt") VALUES (?, ?, ?, ?, ?, ?, ?)`,
				args: ['item-bad', 'Bad', 0, 'manual', 'someday', 'list-1', nowText],
			}),
		).rejects.toThrow(/CHECK constraint failed/)

		await client.execute({
			sql: `UPDATE "ShoppingListItem" SET "name" = ? WHERE "id" = ?`,
			args: ['Roma Tomatoes', 'item-1'],
		})
		const updatedItem = await client.execute({
			sql: `SELECT "checkVersion" FROM "ShoppingListItem" WHERE "id" = ?`,
			args: ['item-1'],
		})
		expect(updatedItem.rows[0]?.checkVersion).toBe(1)

		// No-op update must not bump checkVersion.
		await client.execute({
			sql: `UPDATE "ShoppingListItem" SET "name" = ? WHERE "id" = ?`,
			args: ['Roma Tomatoes', 'item-1'],
		})
		const sameItem = await client.execute({
			sql: `SELECT "checkVersion" FROM "ShoppingListItem" WHERE "id" = ?`,
			args: ['item-1'],
		})
		expect(sameItem.rows[0]?.checkVersion).toBe(1)

		// 4. MealPlan.weekStart and Meal.date are all normalized TEXT ISO-8601 UTC.
		const plans = await client.execute(
			`SELECT "id", typeof("weekStart") AS kind, "weekStart" FROM "MealPlan" ORDER BY "id"`,
		)
		expect(plans.rows).toEqual([
			{
				id: 'plan-solo-int',
				kind: 'text',
				weekStart: '2026-12-21T00:00:00.000+00:00',
			},
			{
				id: 'plan-twin-text',
				kind: 'text',
				weekStart: '2026-12-14T00:00:00.000+00:00',
			},
		])
		for (const row of plans.rows) {
			expect(String(row.weekStart)).toMatch(ISO_UTC_PLUS_ZERO)
		}

		// 5. Twin Meals both survived and point at the text MealPlan.
		const meals = await client.execute(
			`SELECT "id", "mealPlanId", typeof("date") AS kind, "date" FROM "Meal" ORDER BY "id"`,
		)
		expect(meals.rows).toEqual([
			{
				id: 'meal-solo-int',
				mealPlanId: 'plan-solo-int',
				kind: 'text',
				date: '2026-12-22T00:00:00.000+00:00',
			},
			{
				id: 'meal-twin-int',
				mealPlanId: 'plan-twin-text',
				kind: 'text',
				date: '2026-12-15T00:00:00.000+00:00',
			},
			{
				id: 'meal-twin-text',
				mealPlanId: 'plan-twin-text',
				kind: 'text',
				date: '2026-12-16T00:00:00.000+00:00',
			},
		])
		for (const row of meals.rows) {
			expect(String(row.date)).toMatch(ISO_UTC_PLUS_ZERO)
		}

		// 6. All 7 new indexes exist and none of the 5 dropped indexes exist.
		const indexes = await client.execute(
			`SELECT name FROM sqlite_master WHERE type = 'index'`,
		)
		const indexNames = new Set(indexes.rows.map((row) => String(row.name)))
		for (const name of ADDED_INDEXES) {
			expect(indexNames.has(name), `expected index ${name} to exist`).toBe(true)
		}
		for (const name of DROPPED_INDEXES) {
			expect(indexNames.has(name), `expected index ${name} to be dropped`).toBe(
				false,
			)
		}

		// 7. Prisma findUnique resolves both normalized MealPlans by composite key.
		prisma = new PrismaClient({ adapter: new PrismaLibSql({ url }) })
		const foundTwin = await prisma.mealPlan.findUnique({
			where: {
				householdId_weekStart: {
					householdId: 'hh-1',
					weekStart: new Date('2026-12-14T00:00:00.000Z'),
				},
			},
			include: { meals: { orderBy: { id: 'asc' } } },
		})
		expect(foundTwin?.id).toBe('plan-twin-text')
		expect(foundTwin?.meals.map((meal) => meal.id)).toEqual([
			'meal-twin-int',
			'meal-twin-text',
		])

		const foundSolo = await prisma.mealPlan.findUnique({
			where: {
				householdId_weekStart: {
					householdId: 'hh-1',
					weekStart: new Date('2026-12-21T00:00:00.000Z'),
				},
			},
			include: { meals: true },
		})
		expect(foundSolo?.id).toBe('plan-solo-int')
		expect(foundSolo?.meals.map((meal) => meal.date.toISOString())).toEqual([
			'2026-12-22T00:00:00.000Z',
		])
	} finally {
		await prisma?.$disconnect()
		client.close()
		await fs.rm(tempDir, { recursive: true, force: true })
	}
})
