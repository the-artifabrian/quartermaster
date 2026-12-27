// Invite links, leaving and removing members in Household settings.
import { RouterContextProvider } from 'react-router'
import { expect, test } from 'vitest'
import { getSessionExpirationDate } from '#app/utils/auth.server.ts'
import { prisma } from '#app/utils/db.server.ts'
import { getToast } from '#app/utils/toast.server.ts'
import { createUser } from '#tests/db-utils.ts'
import { BASE_URL, getSessionCookieHeader } from '#tests/utils.ts'
import { action, loader } from './household.tsx'
import '#tests/setup/db-setup.ts'

/** An owner and a member sharing a Household, each with a session. */
async function sharedHousehold() {
	return prisma.$transaction(async (tx) => {
		const owner = await tx.session.create({
			data: {
				expirationDate: getSessionExpirationDate(),
				user: { create: createUser() },
			},
			select: { id: true, userId: true },
		})
		const member = await tx.session.create({
			data: {
				expirationDate: getSessionExpirationDate(),
				user: { create: createUser() },
			},
			select: { id: true, userId: true },
		})
		const household = await tx.household.create({
			data: {
				name: 'Shared Household',
				members: {
					create: [
						{ userId: owner.userId, role: 'owner' },
						{ userId: member.userId, role: 'member' },
					],
				},
			},
			select: { id: true },
		})
		return { owner, member, householdId: household.id }
	})
}

const path = '/settings/profile/household'

async function post(session: { id: string }, fields: Record<string, string>) {
	return action({
		request: new Request(`${BASE_URL}${path}`, {
			method: 'POST',
			headers: {
				cookie: await getSessionCookieHeader(session),
				'Content-Type': 'application/x-www-form-urlencoded',
			},
			body: new URLSearchParams(fields).toString(),
		}),
		params: {},
		context: new RouterContextProvider(),
		pattern: path,
		url: new URL(`${BASE_URL}${path}`),
	}).catch((error: unknown) => error)
}

function leave(session: { id: string }) {
	return post(session, { intent: 'leave-household' })
}

async function load(session: { id: string }) {
	return loader({
		request: new Request(`${BASE_URL}${path}`, {
			headers: { cookie: await getSessionCookieHeader(session) },
		}),
		params: {},
		context: new RouterContextProvider(),
		pattern: path,
		url: new URL(`${BASE_URL}${path}`),
	})
}

async function liveInvite(householdId: string, createdById: string) {
	return prisma.householdInvite.create({
		data: {
			token: crypto.randomUUID(),
			expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
			householdId,
			createdById,
		},
		select: { id: true, token: true },
	})
}

test('a member who is not the owner never gets a live invite token', async () => {
	const { owner, member, householdId } = await sharedHousehold()
	const invite = await liveInvite(householdId, owner.userId)

	const data = await load(member)

	expect(JSON.stringify(data)).not.toContain(invite.token)
	expect(data.household.invites).toEqual([])
})

test('the owner still gets the invite token to copy the link', async () => {
	const { owner, householdId } = await sharedHousehold()
	const invite = await liveInvite(householdId, owner.userId)

	const data = await load(owner)

	expect(data.household.invites.map((i) => i.token)).toEqual([invite.token])
})

test('a member who is not the owner cannot make or revoke invites', async () => {
	const { owner, member, householdId } = await sharedHousehold()
	const invite = await liveInvite(householdId, owner.userId)

	const created = await post(member, { intent: 'create-invite' })
	const revoked = await post(member, {
		intent: 'revoke-invite',
		inviteId: invite.id,
	})

	expect((created as Response).status).toBe(403)
	expect(revoked).toBeInstanceOf(Error)
	expect(
		await prisma.householdInvite.findMany({
			where: { householdId },
			select: { id: true },
		}),
	).toEqual([{ id: invite.id }])
})

const leftEvents = (householdId: string) =>
	prisma.householdEvent.count({
		where: { householdId, type: 'household_member_left' },
	})

/** The toast a refused action's response sets, read back as the next request would. */
async function toastFrom(result: unknown) {
	const headers = (result as { init: { headers: Headers } }).init.headers
	const cookie = headers
		.getSetCookie()
		.map((setCookie) => setCookie.split(';')[0])
		.join('; ')
	const { toast } = await getToast(
		new Request(`${BASE_URL}${path}`, { headers: { cookie } }),
	)
	return toast
}

// The refusal comes as a toast, since the page may be from before they became
// owner.
test('a member who has become owner since the page loaded cannot leave, and is told why', async () => {
	const { owner, householdId } = await sharedHousehold()

	const result = await leave(owner)

	expect(await toastFrom(result)).toMatchObject({
		type: 'error',
		description: 'You’re the owner now, so you can’t leave.',
	})
	expect(await leftEvents(householdId)).toBe(0)
	expect(
		await prisma.householdMember.findFirst({
			where: { userId: owner.userId },
			select: { householdId: true, role: true },
		}),
	).toEqual({ householdId, role: 'owner' })
})

test('a member who leaves is announced to the Household they left', async () => {
	const { member, householdId } = await sharedHousehold()

	const result = await leave(member)

	expect((result as Response).status).toBe(302)
	expect(
		await prisma.householdEvent.findMany({
			where: { householdId, type: 'household_member_left' },
			select: { userId: true },
		}),
	).toEqual([{ userId: member.userId }])
	const membership = await prisma.householdMember.findFirstOrThrow({
		where: { userId: member.userId },
		select: { householdId: true },
	})
	expect(membership.householdId).not.toBe(householdId)
})

test('someone who is no longer the owner cannot remove a member, and is told why', async () => {
	const { owner, member, householdId } = await sharedHousehold()

	const result = await post(member, {
		intent: 'remove-member',
		targetUserId: owner.userId,
	})

	expect(await toastFrom(result)).toMatchObject({
		type: 'error',
		description: 'Only the owner can remove people.',
	})
	expect(await leftEvents(householdId)).toBe(0)
	expect(
		await prisma.householdMember.findMany({
			where: { householdId },
			select: { userId: true, role: true },
			orderBy: { role: 'desc' },
		}),
	).toEqual([
		{ userId: owner.userId, role: 'owner' },
		{ userId: member.userId, role: 'member' },
	])
})

test('revoking an invite removes it and returns a confirmation toast', async () => {
	const { owner, householdId } = await sharedHousehold()
	const invite = await liveInvite(householdId, owner.userId)

	const result = await post(owner, {
		intent: 'revoke-invite',
		inviteId: invite.id,
	})

	expect(await toastFrom(result)).toMatchObject({
		type: 'success',
		description: 'Invite link revoked.',
	})
	expect(await prisma.householdInvite.count({ where: { id: invite.id } })).toBe(
		0,
	)
})
