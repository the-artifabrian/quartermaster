import { EventEmitter } from 'node:events'
import { remember } from '@epic-web/remember'
import { prisma } from './db.server.ts'

export type HouseholdEventType =
	| 'shopping_list_generated'
	| 'shopping_list_item_added'
	| 'shopping_list_item_toggled'
	| 'shopping_list_item_edited'
	| 'shopping_list_item_deleted'
	| 'shopping_list_cleared'
	| 'shopping_list_restored'
	| 'household_member_joined'
	| 'household_member_left'

export interface HouseholdEventData {
	id: string
	type: HouseholdEventType
	payload: Record<string, unknown>
	userId: string
	username: string
	householdId: string
	createdAt: string
}

export const householdEventBus = remember(
	'householdEventBus',
	() => new EventEmitter(),
)
householdEventBus.setMaxListeners(50)

export async function emitHouseholdEvent({
	type,
	payload,
	userId,
	householdId,
	originClientId,
}: {
	type: HouseholdEventType
	payload: Record<string, unknown>
	userId: string
	householdId: string
	originClientId?: unknown
}) {
	try {
		if (typeof originClientId === 'string' && originClientId.length <= 100) {
			payload = { ...payload, originClientId }
		}
		const user = await prisma.user.findUnique({
			where: { id: userId },
			select: { name: true, username: true },
		})
		const username = user?.name ?? user?.username ?? 'Someone'

		const event = await prisma.householdEvent.create({
			data: {
				type,
				payload: JSON.stringify(payload),
				householdId,
				userId,
			},
			select: { id: true, createdAt: true },
		})

		const eventData: HouseholdEventData = {
			id: event.id,
			type,
			payload,
			userId,
			username,
			householdId,
			createdAt: event.createdAt.toISOString(),
		}

		householdEventBus.emit(`household:${householdId}`, eventData)
	} catch {
		// Ignore it. Event emission is fire-and-forget
		// and should never break the main request flow
	}
}
