// Restores the Staples and other household ingredients in an export file.

import { type z } from 'zod'
import { prisma } from '#app/utils/db.server.ts'
import { writeTransaction } from '#app/utils/write-transaction.server.ts'
import { type ImportHouseholdIngredientSchema } from './+backup-format.ts'

type ImportHouseholdIngredient = z.infer<typeof ImportHouseholdIngredientSchema>

/**
 * Household ingredients, Staples included. Only Staples are counted, since
 * they are all anyone sees: deleting a Staple only unmarks its row, and the
 * export keeps those rows too. A row the Household already has keeps its own
 * name. A Staple in the file marks it a Staple again, the way a Staple deleted
 * since the export comes back, and a row in the file that isn't a Staple never
 * unmarks one.
 */
export async function importHouseholdIngredients(
	householdIngredients: ImportHouseholdIngredient[],
	householdId: string,
) {
	const stats = { created: 0, skipped: 0 }
	await writeTransaction(prisma, async (tx) => {
		const existing = await tx.householdIngredient.findMany({
			where: { householdId },
			select: { canonicalKey: true, isStaple: true },
		})
		const isStapleByKey = new Map(
			existing.map((item) => [item.canonicalKey, item.isStaple]),
		)
		for (const ingredient of householdIngredients) {
			const existingIsStaple = isStapleByKey.get(ingredient.canonicalKey)
			if (existingIsStaple === undefined) {
				await tx.householdIngredient.create({
					data: { ...ingredient, householdId },
				})
				isStapleByKey.set(ingredient.canonicalKey, ingredient.isStaple)
				if (ingredient.isStaple) stats.created++
			} else if (ingredient.isStaple && existingIsStaple) {
				stats.skipped++
			} else if (ingredient.isStaple) {
				await tx.householdIngredient.update({
					where: {
						householdId_canonicalKey: {
							householdId,
							canonicalKey: ingredient.canonicalKey,
						},
					},
					data: { isStaple: true },
				})
				isStapleByKey.set(ingredient.canonicalKey, true)
				stats.created++
			}
		}
	})
	return stats
}
