import { describe, expect, test } from 'vitest'
import { filterOpenInvites, formatMemberRole } from './household.tsx'

describe('Household helpers', () => {
	test('capitalizes known member roles and leaves unknown values intact', () => {
		expect(formatMemberRole('owner')).toBe('Owner')
		expect(formatMemberRole('member')).toBe('Member')
		expect(formatMemberRole('guest')).toBe('guest')
	})

	test('filters the newly generated invite token out of open invites', () => {
		const invites = [
			{
				id: '1',
				token: 'tok-new',
				expiresAt: new Date(),
				createdAt: new Date(),
			},
			{
				id: '2',
				token: 'tok-old',
				expiresAt: new Date(),
				createdAt: new Date(),
			},
		]
		expect(filterOpenInvites(invites, 'tok-new').map((i) => i.id)).toEqual([
			'2',
		])
		expect(filterOpenInvites(invites, null).map((i) => i.id)).toEqual([
			'1',
			'2',
		])
		expect(filterOpenInvites(invites, 'tok-missing').map((i) => i.id)).toEqual([
			'1',
			'2',
		])
	})
})
