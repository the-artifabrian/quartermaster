import { describe, expect, test } from 'vitest'
import {
	formatEventBatch,
	formatEventMessage,
	MAX_INDIVIDUAL_TOASTS,
} from './household-event-messages.ts'

describe('formatEventMessage', () => {
	test('shopping_list_generated', () => {
		const result = formatEventMessage(
			'shopping_list_generated',
			{ count: 24 },
			'Alex',
		)
		expect(result.message).toBe('Alex updated Shopping (24 items)')
		expect(result.url).toBe('/shopping')
	})

	test('shopping_list_generated with one item', () => {
		const result = formatEventMessage(
			'shopping_list_generated',
			{ count: 1 },
			'Alex',
		)
		expect(result.message).toBe('Alex updated Shopping (1 item)')
	})

	test('shopping_list_item_added', () => {
		const result = formatEventMessage(
			'shopping_list_item_added',
			{ name: 'Butter' },
			'Alex',
		)
		expect(result.message).toBe('Alex added Butter to Shopping')
		expect(result.url).toBe('/shopping')
	})

	test('shopping_list_item_added bulk voice', () => {
		const result = formatEventMessage(
			'shopping_list_item_added',
			{ count: 3, source: 'voice' },
			'Alex',
		)
		expect(result.message).toBe('Alex added 3 items to Shopping')
		expect(result.message).not.toContain('undefined')
		expect(result.url).toBe('/shopping')
	})

	test('shopping_list_item_added bulk staples singular', () => {
		const result = formatEventMessage(
			'shopping_list_item_added',
			{ count: 1, source: 'staples' },
			'Alex',
		)
		expect(result.message).toBe('Alex added 1 item to Shopping')
		expect(result.message).not.toContain('undefined')
		expect(result.url).toBe('/shopping')
	})

	test('shopping_list_item_added missing fields never emits undefined', () => {
		const result = formatEventMessage('shopping_list_item_added', {}, 'Alex')
		expect(result.message).toBe('Alex updated Shopping')
		expect(result.message).not.toContain('undefined')
		expect(result.url).toBe('/shopping')
	})

	test('shopping_list_item_toggled - checked', () => {
		const result = formatEventMessage(
			'shopping_list_item_toggled',
			{ name: 'Milk', checked: true },
			'Alex',
		)
		expect(result.message).toBe('Alex checked off Milk on Shopping')
		expect(result.url).toBe('/shopping')
	})

	test('shopping_list_item_toggled - unchecked', () => {
		const result = formatEventMessage(
			'shopping_list_item_toggled',
			{ name: 'Milk', checked: false },
			'Alex',
		)
		expect(result.message).toBe('Alex unchecked Milk on Shopping')
	})

	test('shopping_list_item_edited', () => {
		const result = formatEventMessage(
			'shopping_list_item_edited',
			{ name: 'Whole Milk' },
			'Alex',
		)
		expect(result.message).toBe('Alex edited Whole Milk on Shopping')
		expect(result.url).toBe('/shopping')
	})

	test('shopping_list_item_edited bulk move', () => {
		const result = formatEventMessage(
			'shopping_list_item_edited',
			{ count: 2, horizon: 'next' },
			'Alex',
		)
		expect(result.message).toBe('Alex moved 2 items on Shopping')
		expect(result.message).not.toContain('undefined')
		expect(result.url).toBe('/shopping')
	})

	test('shopping_list_item_edited bulk move singular', () => {
		const result = formatEventMessage(
			'shopping_list_item_edited',
			{ count: 1, horizon: 'later' },
			'Alex',
		)
		expect(result.message).toBe('Alex moved 1 item on Shopping')
		expect(result.message).not.toContain('undefined')
	})

	test('shopping_list_item_edited missing fields never emits undefined', () => {
		const result = formatEventMessage('shopping_list_item_edited', {}, 'Alex')
		expect(result.message).toBe('Alex updated Shopping')
		expect(result.message).not.toContain('undefined')
		expect(result.url).toBe('/shopping')
	})

	test('missing fields on other shopping events never emit undefined', () => {
		for (const type of [
			'shopping_list_generated',
			'shopping_list_item_toggled',
			'shopping_list_item_deleted',
			'shopping_list_restored',
		]) {
			const result = formatEventMessage(type, {}, 'Alex')
			expect(result.message).not.toContain('undefined')
			expect(result.url).toBe('/shopping')
		}
	})

	test('shopping_list_item_deleted', () => {
		const result = formatEventMessage(
			'shopping_list_item_deleted',
			{ name: 'Butter' },
			'Alex',
		)
		expect(result.message).toBe('Alex removed Butter from Shopping')
		expect(result.url).toBe('/shopping')
	})

	test('shopping_list_cleared', () => {
		const result = formatEventMessage('shopping_list_cleared', {}, 'Alex')
		expect(result.message).toBe('Alex cleared checked items from Shopping')
		expect(result.url).toBe('/shopping')
	})

	test('shopping_list_restored', () => {
		const result = formatEventMessage(
			'shopping_list_restored',
			{ name: '2 checked items' },
			'Alex',
		)
		expect(result.message).toBe('Alex put 2 checked items back on Shopping')
		expect(result.url).toBe('/shopping')
	})

	test('a retired event type from an older release still reads sanely', () => {
		// 'shopping_list_to_inventory' rows can still be in a household's events.
		const result = formatEventMessage(
			'shopping_list_to_inventory' as never,
			{ count: 3 },
			'Alex',
		)
		expect(result.message).toBe('Alex made a change')
		expect(result.url).toBeNull()
	})

	test('household_member_joined', () => {
		const result = formatEventMessage('household_member_joined', {}, 'Sam')
		expect(result.message).toBe('Sam joined the Household')
		expect(result.url).toBeNull()
	})

	test('household_member_left', () => {
		const result = formatEventMessage('household_member_left', {}, 'Sam')
		expect(result.message).toBe('Sam left the Household')
		expect(result.url).toBeNull()
	})

	test('unknown event type', () => {
		const result = formatEventMessage('something_unknown', {}, 'Alex')
		expect(result.message).toBe('Alex made a change')
		expect(result.url).toBeNull()
	})
})

describe('formatEventBatch', () => {
	const event = (type: string, payload: Record<string, unknown> = {}) => ({
		type,
		payload,
		username: 'Sam',
	})

	test('small batches toast one message per event', () => {
		const result = formatEventBatch([
			event('shopping_list_item_added', { name: 'Butter' }),
			event('household_member_joined'),
		])
		expect(result).toHaveLength(2)
		expect(result[0]?.message).toBe('Sam added Butter to Shopping')
		expect(result[1]?.message).toBe('Sam joined the Household')
	})

	test('a batch at the cap is still one toast per event', () => {
		const events = Array.from({ length: MAX_INDIVIDUAL_TOASTS }, () =>
			event('shopping_list_item_added', { name: 'Butter' }),
		)
		expect(formatEventBatch(events)).toHaveLength(MAX_INDIVIDUAL_TOASTS)
	})

	test('a burst past the cap collapses into one summary toast', () => {
		const events = Array.from({ length: 50 }, (_, i) =>
			event('shopping_list_item_toggled', { name: `Item ${i}`, checked: true }),
		)
		const result = formatEventBatch(events)
		expect(result).toHaveLength(1)
		expect(result[0]?.message).toBe('50 Household updates while you were away')
		// Every event points at /shopping, so the summary can link there.
		expect(result[0]?.url).toBe('/shopping')
	})

	test('a mixed burst drops the View link rather than guessing', () => {
		const result = formatEventBatch([
			event('shopping_list_item_added', { name: 'Butter' }),
			event('shopping_list_item_added', { name: 'Eggs' }),
			event('shopping_list_to_inventory' as never, { count: 3 }),
			event('household_member_joined'),
		])
		expect(result).toHaveLength(1)
		expect(result[0]?.message).toBe('4 Household updates while you were away')
		expect(result[0]?.url).toBeNull()
	})

	test('an empty batch produces no toasts', () => {
		expect(formatEventBatch([])).toEqual([])
	})
})
