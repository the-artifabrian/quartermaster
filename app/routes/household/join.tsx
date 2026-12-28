import { Form, useNavigation } from 'react-router'
import { StatusButton } from '#app/components/ui/status-button.tsx'
import { requireUserId } from '#app/utils/auth.server.ts'
import { prisma } from '#app/utils/db.server.ts'
import { emitHouseholdEvent } from '#app/utils/household-events.server.ts'
import { getInviteByToken, acceptInvite } from '#app/utils/household.server.ts'
import { redirectWithToast } from '#app/utils/toast.server.ts'
import { type Route } from './+types/join.ts'

export const meta: Route.MetaFunction = () => {
	return [{ title: 'Join Household | Quartermaster' }]
}

export async function loader({ request }: Route.LoaderArgs) {
	const userId = await requireUserId(request)
	const url = new URL(request.url)
	const token = url.searchParams.get('token')

	if (!token) {
		throw await redirectWithToast('/', {
			type: 'error',
			description: 'This invite link is invalid or has expired',
		})
	}

	const invite = await getInviteByToken(token)
	if (!invite) {
		throw await redirectWithToast('/', {
			type: 'error',
			description: 'This invite link is invalid or has expired',
		})
	}

	// Check if user is already a member
	const existingMember = await prisma.householdMember.findUnique({
		where: {
			householdId_userId: { householdId: invite.householdId, userId },
		},
	})
	if (existingMember) {
		throw await redirectWithToast('/settings/profile/household', {
			type: 'message',
			description: 'You’re already in this Household',
		})
	}

	const [inviteDetails, currentMembership] = await Promise.all([
		prisma.householdInvite.findUnique({
			where: { id: invite.id },
			select: {
				createdBy: { select: { name: true, username: true } },
			},
		}),
		prisma.householdMember.findFirst({
			where: { userId },
			select: { householdId: true },
		}),
	])
	const currentMemberCount = currentMembership
		? await prisma.householdMember.count({
				where: { householdId: currentMembership.householdId },
			})
		: 0
	const currentHouseholdState: 'none' | 'solo' | 'shared' =
		currentMemberCount === 0
			? 'none'
			: currentMemberCount === 1
				? 'solo'
				: 'shared'

	return {
		householdName: invite.household.name,
		inviterName:
			inviteDetails?.createdBy.name?.trim() ||
			inviteDetails?.createdBy.username?.trim() ||
			null,
		currentHouseholdState,
		token,
	}
}

export async function action({ request }: Route.ActionArgs) {
	const userId = await requireUserId(request)
	const formData = await request.formData()
	const intent = formData.get('intent')
	const token = formData.get('token')

	if (typeof token !== 'string') {
		throw await redirectWithToast('/', {
			type: 'error',
			description: 'This invite link is invalid or has expired',
		})
	}

	if (intent === 'decline') {
		return redirectWithToast('/', {
			type: 'message',
			description: 'Invite declined',
		})
	}

	try {
		const { householdId, leftHouseholdId } = await acceptInvite(token, userId)
		// Neither throws: a failed event is dropped and the join stands.
		await emitHouseholdEvent({
			type: 'household_member_joined',
			payload: {},
			userId,
			householdId,
		})
		// The people left behind hear about it, as they do when someone leaves.
		if (leftHouseholdId) {
			await emitHouseholdEvent({
				type: 'household_member_left',
				payload: {},
				userId,
				householdId: leftHouseholdId,
			})
		}
		return redirectWithToast('/recipes', {
			type: 'success',
			description: 'You’ve joined the Household.',
		})
	} catch (error) {
		const knownMessages = [
			'Invalid or expired invite',
			'You’re already in this Household',
		]
		const isKnown =
			error instanceof Error && knownMessages.includes(error.message)
		if (!isKnown) {
			console.error('Failed to join household', { userId }, error)
		}
		const message = isKnown
			? error.message
			: 'Couldn’t join the Household. Try again.'
		return redirectWithToast('/', {
			type: 'error',
			description: message,
		})
	}
}

export default function JoinHousehold({ loaderData }: Route.ComponentProps) {
	const { householdName, inviterName, currentHouseholdState, token } =
		loaderData
	const navigation = useNavigation()
	const isSubmitting =
		navigation.state !== 'idle' && navigation.formMethod != null
	const submittingIntent = isSubmitting
		? navigation.formData?.get('intent')
		: null

	const dataOutcome =
		currentHouseholdState === 'solo'
			? `Your Recipes, Menus, Plan, Staples, and Shopping will move to ${householdName}.`
			: currentHouseholdState === 'shared'
				? `Your Recipes will be copied to ${householdName}. Your current Household’s Menus, Plan, Staples, and Shopping will stay behind.`
				: null

	return (
		<div className="container max-w-md pt-12 pb-24">
			<h1 className="text-edit-title mb-4 font-serif">Join Household</h1>
			<p className="text-muted-foreground text-base leading-relaxed">
				{inviterName ? (
					<>
						<strong className="text-foreground font-medium">
							{inviterName}
						</strong>{' '}
						invited you to join{' '}
					</>
				) : (
					'You’ve been invited to join '
				)}
				<strong className="text-foreground font-medium">{householdName}</strong>
				.
			</p>
			{dataOutcome ? (
				<p className="text-muted-foreground mt-3 text-base leading-relaxed">
					{dataOutcome}
				</p>
			) : null}
			<Form method="POST" className="mt-8 flex gap-3">
				<input type="hidden" name="token" value={token} />
				<StatusButton
					type="submit"
					name="intent"
					value="accept"
					size="lg"
					className="flex-1 text-sm"
					status={submittingIntent === 'accept' ? 'pending' : 'idle'}
					disabled={isSubmitting}
				>
					Accept
				</StatusButton>
				<StatusButton
					type="submit"
					name="intent"
					value="decline"
					variant="outline"
					size="lg"
					className="flex-1 text-sm"
					status={submittingIntent === 'decline' ? 'pending' : 'idle'}
					disabled={isSubmitting}
				>
					Decline
				</StatusButton>
			</Form>
		</div>
	)
}
