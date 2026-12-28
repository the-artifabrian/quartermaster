import { parseWithZod } from '@conform-to/zod/v4'
import { invariantResponse } from '@epic-web/invariant'
import { data, redirect } from 'react-router'
import { type PrismaClient } from '#app/generated/prisma/client.ts'
import { getWeekStart, serializeDate } from '#app/utils/date.ts'
import { emitHouseholdEvent } from '#app/utils/household-events.server.ts'
import { requireUserWithHousehold } from '#app/utils/household.server.ts'
import {
	AddMealSchema,
	AddMenuSchema,
	AddTextMealSchema,
	MealDetailsSchema,
} from '#app/utils/meal-plan-validation.ts'
import { ensureMealPlan } from '#app/utils/meal-plan.server.ts'
import {
	addRecipeToMeal,
	createMealWithItems,
	createRecipeMeal,
	moveMealInDay,
	setItemCooked,
	setItemMultiplier,
	setMealCooked,
} from '#app/utils/meal.server.ts'
import { ScaleMultiplierSchema } from '#app/utils/menu-validation.ts'
import { EMPTY_MENU_MESSAGE, planMenu } from '#app/utils/plan-menu.server.ts'
import { isPlainBasicIngredient } from '#app/utils/ingredient-identity.server.ts'
import { loadMealShoppingDemand } from '#app/utils/meal-shopping.server.ts'
import {
	servingInstantFromWallTime,
	servingWallTime,
} from '#app/utils/serving-time.ts'
import {
	reconcileMealShoppingContributionsInTransaction,
	replaceMealShoppingContributionsInTransaction,
} from '#app/utils/shopping-contribution.server.ts'
import {
	annotateShoppingDemand,
	loadShoppingAvailability,
} from '#app/utils/shopping-list.server.ts'
import { ensureShoppingList } from '#app/utils/shopping-list-persistence.server.ts'
import { writeTransaction } from '#app/utils/write-transaction.server.ts'

/**
 * What `addMeal` reports back: which Meal now holds the Recipe, whether this
 * request created it, the multiplier that Meal actually carries, and where to
 * open it. Both add-to-Plan callers render from this.
 */
export type PlannedMealResult = {
	id: string
	created: boolean
	scaleMultiplier: number
	href: string
}

/** Deep-link to one Meal in Plan: the week it lives in, focused on the card. */
function mealPlanHref({ date, mealId }: { date: Date; mealId: string }) {
	return `/plan?weekStart=${serializeDate(getWeekStart(date))}&mealId=${encodeURIComponent(mealId)}`
}

type PlanActionUser = Pick<
	Awaited<ReturnType<typeof requireUserWithHousehold>>,
	'userId' | 'householdId'
>

export function createPlanAction(
	db: PrismaClient,
	requirePlanUser: (
		request: Request,
	) => Promise<PlanActionUser> = requireUserWithHousehold,
) {
	return async function planAction({ request }: { request: Request }) {
		const { userId, householdId } = await requirePlanUser(request)
		const formData = await request.formData()
		const intent = formData.get('intent')

		// Every id submitted by the client is re-resolved through the household
		// before any write, so other households' Meals, items, and Recipes 404.
		async function requireMeal(
			mealId: unknown,
			mealDb: Pick<PrismaClient, 'meal'> = db,
		) {
			invariantResponse(typeof mealId === 'string', 'Meal ID is required')
			const meal = await mealDb.meal.findFirst({
				where: { id: mealId, mealPlan: { householdId } },
			})
			invariantResponse(meal, 'Meal not found', { status: 404 })
			return meal
		}
		async function requireItem(itemId: unknown) {
			invariantResponse(typeof itemId === 'string', 'Item ID is required')
			const item = await db.mealRecipeItem.findFirst({
				where: { id: itemId, meal: { mealPlan: { householdId } } },
			})
			invariantResponse(item, 'Item not found', { status: 404 })
			return item
		}
		async function requireRecipe(recipeId: string) {
			const recipe = await db.recipe.findFirst({
				where: { id: recipeId, householdId },
				select: { id: true, title: true },
			})
			invariantResponse(recipe, 'Recipe not found', { status: 404 })
			return recipe
		}

		// The one-Recipe fast path: date + Recipe (+ optional label/multiplier)
		// becomes a new ordered Meal.
		if (intent === 'addMeal') {
			const submission = parseWithZod(formData, { schema: AddMealSchema })
			if (submission.status !== 'success') {
				return { status: 'error' as const, submission: submission.reply() }
			}
			const { date, recipeId, label, multiplier } = submission.value
			const recipe = await requireRecipe(recipeId)
			const mealPlan = await ensureMealPlan(db, {
				householdId,
				weekStart: getWeekStart(date),
			})
			const { created, mealId, scaleMultiplier } = await createRecipeMeal(db, {
				mealPlanId: mealPlan.id,
				date,
				label: label ?? null,
				recipe,
				scaleMultiplier: multiplier ?? 1,
			})
			// Both callers report what is actually planned: a semantic
			// match keeps its own multiplier, so success alone would imply the
			// requested scale was applied. The href points at that exact Meal.
			const meal: PlannedMealResult = {
				id: mealId,
				created,
				scaleMultiplier,
				href: mealPlanHref({ date, mealId }),
			}
			return { status: 'success' as const, meal }
		}

		// The saved-Menu fast path mirrors Recipe selection in Plan: the chosen
		// day and optional label are already known, while the shared Menu planning
		// module applies the Menu's default guest context and freezes its contents.
		if (intent === 'addMenu') {
			const submission = parseWithZod(formData, { schema: AddMenuSchema })
			if (submission.status !== 'success') {
				return { status: 'error' as const, submission: submission.reply() }
			}
			const { date, menuId, label } = submission.value
			const result = await planMenu(db, {
				householdId,
				menuId,
				date,
				label: label ?? null,
			})
			if (!result.created) {
				return {
					status: 'error' as const,
					menuError: EMPTY_MENU_MESSAGE,
				}
			}
			return { status: 'success' as const }
		}

		if (intent === 'addTextMeal') {
			const submission = parseWithZod(formData, { schema: AddTextMealSchema })
			if (submission.status !== 'success') {
				return { status: 'error' as const, submission: submission.reply() }
			}
			const { date, label, text } = submission.value
			const mealPlan = await ensureMealPlan(db, {
				householdId,
				weekStart: getWeekStart(date),
			})
			await createMealWithItems(db, {
				mealPlanId: mealPlan.id,
				date,
				label: label ?? null,
				genericText: text,
				items: [],
			})
			return { status: 'success' as const }
		}

		if (intent === 'addRecipeToMeal') {
			const meal = await requireMeal(formData.get('mealId'))
			invariantResponse(meal.genericText == null, 'Meal is text-only', {
				status: 400,
			})
			const recipeId = formData.get('recipeId')
			invariantResponse(typeof recipeId === 'string', 'Recipe ID is required')
			const recipe = await requireRecipe(recipeId)
			await addRecipeToMeal(db, { meal, recipe })
			return { status: 'success' as const }
		}

		if (intent === 'setItemCooked') {
			const item = await requireItem(formData.get('itemId'))
			// The form submits the target state rather than asking the server to
			// flip, so duplicate/rapid submissions are idempotent (last write wins).
			const cooked = formData.get('cooked') === 'true'
			await setItemCooked(db, { itemId: item.id, cooked })
			return { status: 'success' as const }
		}

		if (intent === 'setMealCooked') {
			const meal = await requireMeal(formData.get('mealId'))
			const cooked = formData.get('cooked') === 'true'
			await setMealCooked(db, { meal, cooked })
			return { status: 'success' as const }
		}

		if (intent === 'setItemMultiplier') {
			const item = await requireItem(formData.get('itemId'))
			const parsed = ScaleMultiplierSchema.safeParse(formData.get('multiplier'))
			if (!parsed.success) {
				return {
					status: 'error' as const,
					multiplierError: parsed.error.issues[0]?.message ?? 'Invalid value',
				}
			}
			await setItemMultiplier(db, {
				itemId: item.id,
				scaleMultiplier: parsed.data,
			})
			return { status: 'success' as const }
		}

		// Puts one Meal's ingredients on Shopping. Planning itself never touches
		// Shopping. buildShoppingDemand works out the lines, the Staples check
		// drops the ones the household usually has, and each line written leaves
		// a contribution keyed to this Meal.
		if (intent === 'addMealToShopping' || intent === 'refreshMealShopping') {
			const meal = await requireMeal(formData.get('mealId'))
			// A text-only Meal puts nothing on Shopping.
			invariantResponse(
				meal.genericText == null,
				'A text-only Meal has no Shopping behavior',
				{ status: 400 },
			)

			const shoppingList = await ensureShoppingList(db, {
				userId,
				householdId,
			})
			const refresh = intent === 'refreshMealShopping'
			const result = await writeTransaction(db, async (tx) => {
				const currentMeal = await tx.meal.findFirst({
					where: { id: meal.id, mealPlan: { householdId }, genericText: null },
					select: { id: true },
				})
				if (!currentMeal) return null
				const demand = (
					await loadMealShoppingDemand(tx, { mealIds: [meal.id] })
				).get(meal.id)!
				const availability = await loadShoppingAvailability(tx, householdId)
				// Match From Plan: skip plain pantry basics unless explicitly
				// written as a Shopping line on a note card.
				const lines = annotateShoppingDemand(
					demand.lines,
					availability,
				).lines.filter(
					(line) => line.fromNote || !isPlainBasicIngredient({ name: line.name }),
				)
				return refresh
					? await replaceMealShoppingContributionsInTransaction(tx, {
							mealId: meal.id,
							listId: shoppingList.id,
							lines,
							keepIdentities: demand.cookedIdentities,
							neverLower: demand.cookedRecipeGone,
						})
					: await reconcileMealShoppingContributionsInTransaction(tx, {
							mealId: meal.id,
							listId: shoppingList.id,
							lines,
						})
			})
			// Deleted, or made text-only, by someone else since it was found
			// above. The Plan reloads after this answer and shows it gone.
			if (!result) return { status: 'gone' as const }

			// Attaching or changing a contribution can change a manual or
			// source-Meal row's displayed total without creating a row, so other
			// open Shopping clients hear about every change they would see.
			const changedCount =
				result.createdRowCount +
				(result.attachedCount ?? 0) +
				result.promotedRowCount +
				('updatedContributionCount' in result
					? result.updatedContributionCount + result.removedContributionCount
					: 0)
			if (changedCount > 0) {
				void emitHouseholdEvent({
					originClientId: formData.get('originClientId'),
					type: 'shopping_list_generated',
					payload: { count: changedCount },
					userId,
					householdId,
				})
			}

			return {
				status: 'success' as const,
				shopping: result,
				refreshed: intent === 'refreshMealShopping',
			}
		}

		if (intent === 'moveMeal') {
			const meal = await requireMeal(formData.get('mealId'))
			const direction = formData.get('direction')
			invariantResponse(
				direction === 'up' || direction === 'down',
				'Direction must be up or down',
			)
			await moveMealInDay(db, { meal, direction })
			return { status: 'success' as const }
		}

		if (intent === 'updateMealDetails') {
			const submission = parseWithZod(formData, { schema: MealDetailsSchema })
			if (submission.status !== 'success') {
				return { status: 'error' as const, submission: submission.reply() }
			}
			const { mealId, date, label, time, timeZone, guestCount, text } =
				submission.value
			const moveResult = await writeTransaction(db, async (tx) => {
				const meal = await requireMeal(mealId, tx)
				const moved = date.getTime() !== meal.date.getTime()
				const weekStart = getWeekStart(date)
				const sameWeek =
					getWeekStart(meal.date).getTime() === weekStart.getTime()
				const mealPlanId = sameWeek
					? meal.mealPlanId
					: (await ensureMealPlan(tx, { householdId, weekStart })).id
				let order = meal.order
				if (moved) {
					// Compare semantic dates after reading: recovered SQLite data can
					// store the same date as either INTEGER milliseconds or ISO text.
					const destinationMeals = await tx.meal.findMany({
						where: { mealPlanId },
						select: { date: true, order: true },
					})
					order =
						destinationMeals.reduce(
							(max, other) =>
								other.date.getTime() === date.getTime()
									? Math.max(max, other.order)
									: max,
							-1,
						) + 1
				}
				// Existing times keep their stored zone, including when edited from
				// another browser zone. An unchanged time also keeps its exact
				// instant (which may be either occurrence of an autumn overlap).
				const zone = meal.servingTimeZone ?? timeZone!
				const servingAt =
					time == null
						? null
						: !moved &&
							  meal.servingAt &&
							  servingWallTime(meal.servingAt, zone) === time
							? meal.servingAt
							: servingInstantFromWallTime(date, time, zone)
				await tx.meal.update({
					where: { id: meal.id },
					data: {
						// Rewriting an unchanged INTEGER date as TEXT would change its
						// SQLite sort position among other recovered Meals on that day.
						...(moved ? { date, mealPlanId, order } : {}),
						label: label ?? null,
						servingAt,
						servingTimeZone: servingAt ? zone : null,
						guestCount: guestCount ?? null,
						// Text remains exclusive to text-only Meals.
						...(meal.genericText != null && text != null
							? { genericText: text }
							: {}),
					},
				})
				return { moved, sameWeek, weekStart }
			})
			if (moveResult.moved) {
				const mealHref = mealPlanHref({ date, mealId })
				// Move to… and Edit details submit via a route fetcher that needs a
				// settled success response before showing the Undo toast.
				if (formData.get('noRedirect') === 'true') {
					return {
						status: 'success' as const,
						moved: true,
						sameWeek: moveResult.sameWeek,
						targetDate: serializeDate(date),
						targetWeekStart: serializeDate(moveResult.weekStart),
						mealHref,
					}
				}
				return redirect(mealHref)
			}
			return { status: 'success' as const }
		}

		// An intent this page doesn't send, such as removeItem or removeMeal from
		// a tab opened before Undo (those go to resources/undo-delete). It saves
		// nothing, and the status says so; a 200 would read as done.
		return data({ status: 'error' as const }, { status: 400 })
	}
}
