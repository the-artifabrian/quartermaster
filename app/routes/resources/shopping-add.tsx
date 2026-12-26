import { shoppingActions } from '#app/routes/shopping-action.server.ts'
import { prisma } from '#app/utils/db.server.ts'
import { requireUserWithHousehold } from '#app/utils/household.server.ts'
import { NEXT_SHOP } from '#app/utils/shopping-horizon.ts'
import { ensureShoppingList } from '#app/utils/shopping-list-persistence.server.ts'
import { type Route } from './+types/shopping-add.ts'

const headers = { 'Cache-Control': 'private, no-store' }

/**
 * Plain JSON endpoint for flushing queued offline Shopping quick-adds.
 * Unchecked duplicates on the same horizon succeed as `already_on_list`; a
 * `Later` match queued for `Next shop` is promoted (retrying `add` once if the
 * `Later` row was deleted concurrently).
 */
export async function action({ request }: Route.ActionArgs) {
	try {
		const { userId, householdId } = await requireUserWithHousehold(request)
		const formData = await request.formData()
		const shoppingList = await ensureShoppingList(prisma, {
			userId,
			householdId,
		})
		const add = () =>
			shoppingActions.add({
				formData,
				userId,
				householdId,
				shoppingList,
			})
		let result = await add()

		if (result.status === 'warning') {
			if (
				result.warningType === 'move_to_section' &&
				result.targetHorizon === NEXT_SHOP
			) {
				const moveForm = new FormData()
				moveForm.set('itemId', result.itemId)
				moveForm.set('horizon', NEXT_SHOP)
				const originClientId = formData.get('originClientId')
				if (typeof originClientId === 'string') {
					moveForm.set('originClientId', originClientId)
				}
				try {
					await shoppingActions.move({
						formData: moveForm,
						userId,
						householdId,
						shoppingList,
					})
					return Response.json({ status: 'moved' }, { status: 200, headers })
				} catch (error) {
					if (error instanceof Response && error.status === 404) {
						result = await add()
					} else {
						throw error
					}
				}
			} else {
				return Response.json(
					{ status: 'already_on_list' },
					{ status: 200, headers },
				)
			}
		}

		if (result.status === 'success') {
			return Response.json(
				{ status: 'success', item: result.item },
				{ status: 200, headers },
			)
		}

		if (result.status === 'warning') {
			return Response.json(
				{ status: 'already_on_list' },
				{ status: 200, headers },
			)
		}

		return Response.json({ status: 'invalid' }, { status: 400, headers })
	} catch (error) {
		if (error instanceof Response && error.status < 500) {
			return Response.json(
				{ status: 'denied' },
				{
					status:
						error.status >= 300 && error.status < 400 ? 401 : error.status,
					headers,
				},
			)
		}
		throw error
	}
}
