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

export type HouseholdEventPayloadMap = {
	shopping_list_generated: { count: number }
	shopping_list_item_added:
		| { name: string; source?: 'recipe' }
		| { count: number; source?: 'voice' | 'staples' }
	shopping_list_item_toggled: { name: string; checked: boolean }
	shopping_list_item_edited:
		| { name: string; horizon?: string }
		| { count: number; horizon?: string }
	shopping_list_item_deleted: { name: string }
	shopping_list_cleared: { count?: number }
	shopping_list_restored: { name: string }
	household_member_joined: Record<string, never>
	household_member_left: Record<string, never>
}

export interface HouseholdEventData {
	id: string
	type: HouseholdEventType
	payload: Record<string, unknown> & { originClientId?: string }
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

export async function emitHouseholdEvent<T extends HouseholdEventType>({
	type,
	payload,
	userId,
	householdId,
	originClientId,
}: {
	type: T
	payload: HouseholdEventPayloadMap[T]
	userId: string
	householdId: string
	originClientId?: unknown
}) {
	try {
		const storedPayload: Record<string, unknown> =
			typeof originClientId === 'string' && originClientId.length <= 100
				? { ...payload, originClientId }
				: { ...payload }
		const user = await prisma.user.findUnique({
			where: { id: userId },
			select: { name: true, username: true },
		})
		const username = user?.name ?? user?.username ?? 'Someone'

		const event = await prisma.householdEvent.create({
			data: {
				type,
				payload: JSON.stringify(storedPayload),
				householdId,
				userId,
			},
			select: { id: true, createdAt: true },
		})

		const eventData: HouseholdEventData = {
			id: event.id,
			type,
			payload: storedPayload,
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
