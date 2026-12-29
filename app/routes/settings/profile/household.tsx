import { getFormProps, getInputProps, useForm } from '@conform-to/react'
import { getZodConstraint, parseWithZod } from '@conform-to/zod/v4'
import { useEffect, useRef, useState } from 'react'
import { data, useFetcher } from 'react-router'
import { toast } from 'sonner'
import { z } from 'zod'
import { Divider } from '#app/components/divider.tsx'
import { ErrorList, Field } from '#app/components/forms.tsx'
import { Button } from '#app/components/ui/button.tsx'
import { ConfirmSheet } from '#app/components/ui/confirm-sheet.tsx'
import { Icon } from '#app/components/ui/icon.tsx'
import { StatusButton } from '#app/components/ui/status-button.tsx'
import { prisma } from '#app/utils/db.server.ts'
import { isDemoUser } from '#app/utils/demo.ts'
import { emitHouseholdEvent } from '#app/utils/household-events.server.ts'
import {
	requireUserWithHousehold,
	createHouseholdInvite,
	revokeInvite,
	removeMember,
	leaveHousehold,
	MembershipRefused,
} from '#app/utils/household.server.ts'
import { useRequestInfo } from '#app/utils/request-info.ts'
import {
	createToastHeaders,
	redirectWithToast,
} from '#app/utils/toast.server.ts'
import { type Route } from './+types/household.ts'
import { type SettingsPageHandle } from './_layout.tsx'

export const handle: SettingsPageHandle = {
	pageTitle: 'Household',
}

const RenameSchema = z.object({
	name: z.string().min(1, 'Name the Household').max(100),
})

export async function loader({ request }: Route.LoaderArgs) {
	const { userId, householdId, role } = await requireUserWithHousehold(request)

	const household = await prisma.household.findUniqueOrThrow({
		where: { id: householdId },
		select: {
			id: true,
			name: true,
			members: {
				select: {
					id: true,
					role: true,
					user: {
						select: {
							id: true,
							username: true,
							name: true,
							demoExpiresAt: true,
						},
					},
				},
			},
		},
	})
	// A demo member's username is made up for it ("demo-" and an id), so the
	// page shows that member by name alone.
	const members = household.members.map(
		({ user: { demoExpiresAt, ...user }, ...member }) => ({
			...member,
			user: { ...user, isDemo: isDemoUser({ demoExpiresAt }) },
		}),
	)

	// A live invite's token is the invite: whoever holds it can join. Only the
	// owner, who makes and revokes invites, gets them.
	const invites =
		role === 'owner'
			? await prisma.householdInvite.findMany({
					where: { householdId, usedAt: null, expiresAt: { gt: new Date() } },
					select: { id: true, token: true, expiresAt: true, createdAt: true },
					orderBy: { createdAt: 'desc' },
				})
			: []

	return {
		household: { ...household, members, invites },
		currentUserId: userId,
		currentRole: role,
	}
}

// What a refused leave or removal tells the person who asked. The page they
// asked from may be out of date. A leave is refused only for an owner, or for
// someone already gone.
function leaveRefused(reason: MembershipRefused['reason']) {
	return reason === 'not-in-household'
		? 'You’re not in this Household any more.'
		: 'You’re the owner now, so you can’t leave.'
}
const REMOVE_REFUSED: Record<MembershipRefused['reason'], string> = {
	owner: 'They’re an owner now, so they can’t be removed.',
	'not-owner': 'Only the owner can remove people.',
	'not-in-household': 'They’re not in this Household any more.',
	'removing-self': 'You can’t remove yourself. You’re the owner.',
}

async function refused(description: string) {
	return data(
		{ result: null, inviteToken: null },
		{ headers: await createToastHeaders({ type: 'error', description }) },
	)
}

export function formatMemberRole(role: string) {
	if (role === 'owner') return 'Owner'
	if (role === 'member') return 'Member'
	return role
}

export function filterOpenInvites<T extends { token: string }>(
	invites: T[],
	newToken: string | null | undefined,
): T[] {
	if (!newToken) return invites
	return invites.filter((invite) => invite.token !== newToken)
}

export async function action({ request }: Route.ActionArgs) {
	const { userId, householdId, role } = await requireUserWithHousehold(request)
	const formData = await request.formData()
	const intent = formData.get('intent')

	switch (intent) {
		case 'rename-household': {
			if (role !== 'owner') {
				throw new Response('Only the owner can rename the Household', {
					status: 403,
				})
			}
			const submission = parseWithZod(formData, { schema: RenameSchema })
			if (submission.status !== 'success') {
				return data(
					{ result: submission.reply(), inviteToken: null },
					{ status: 400 },
				)
			}
			await prisma.household.update({
				where: { id: householdId },
				data: { name: submission.value.name },
			})
			return data(
				{ result: submission.reply(), inviteToken: null },
				{
					headers: await createToastHeaders({
						type: 'success',
						description: 'Household renamed.',
					}),
				},
			)
		}
		case 'create-invite': {
			if (role !== 'owner') {
				throw new Response('Only the owner can create invites', {
					status: 403,
				})
			}
			const invite = await createHouseholdInvite(householdId, userId)
			return { result: null, inviteToken: invite.token }
		}
		case 'revoke-invite': {
			const inviteId = formData.get('inviteId')
			if (typeof inviteId !== 'string') {
				throw new Response('Invalid inviteId', { status: 400 })
			}
			await revokeInvite(inviteId, userId, householdId)
			return data(
				{ result: null, inviteToken: null },
				{
					headers: await createToastHeaders({
						type: 'success',
						description: 'Invite link revoked.',
					}),
				},
			)
		}
		case 'remove-member': {
			const targetUserId = formData.get('targetUserId')
			if (typeof targetUserId !== 'string') {
				throw new Response('Invalid targetUserId', { status: 400 })
			}
			// Remove first, so a request naming someone outside this household
			// fails before it can announce a departure.
			try {
				await removeMember(userId, targetUserId, householdId)
			} catch (error) {
				if (!(error instanceof MembershipRefused)) throw error
				return refused(REMOVE_REFUSED[error.reason])
			}
			void emitHouseholdEvent({
				type: 'household_member_left',
				payload: {},
				userId: targetUserId,
				householdId,
			})
			return data(
				{ result: null, inviteToken: null },
				{
					headers: await createToastHeaders({
						type: 'success',
						description: 'Member removed.',
					}),
				},
			)
		}
		case 'leave-household': {
			// The leave checks the role in its own transaction: this page may be
			// from before the member became owner.
			try {
				await leaveHousehold(userId)
			} catch (error) {
				if (!(error instanceof MembershipRefused)) throw error
				return refused(leaveRefused(error.reason))
			}
			// Announce only a departure that happened.
			await emitHouseholdEvent({
				type: 'household_member_left',
				payload: {},
				userId,
				householdId,
			})
			return redirectWithToast('/settings/profile/household', {
				type: 'success',
				description: 'You’ve left the Household.',
			})
		}
		default: {
			throw new Response(`Invalid intent "${intent}"`, { status: 400 })
		}
	}
}

export default function HouseholdSettings({
	loaderData,
}: Route.ComponentProps) {
	const { household, currentUserId, currentRole } = loaderData
	const isOwner = currentRole === 'owner'

	return (
		<div className="grid gap-8">
			{isOwner ? (
				<RenameHouseholdForm name={household.name} />
			) : (
				<div>
					<p className="text-muted-foreground text-label font-semibold">
						Household name
					</p>
					<p className="text-item-name font-medium">{household.name}</p>
				</div>
			)}

			<Divider />

			<div>
				<h3 className="text-recipe-section mb-4 font-serif font-medium">
					Members
				</h3>
				<ul className="divide-border/40 border-border/40 divide-y border-y">
					{household.members.map((member) => (
						<MemberRow
							key={member.id}
							member={member}
							isOwner={isOwner}
							isCurrentUser={member.user.id === currentUserId}
						/>
					))}
				</ul>
			</div>

			{isOwner ? (
				<>
					<Divider />
					<InviteSection invites={household.invites} />
				</>
			) : null}

			{!isOwner ? (
				<>
					<Divider />
					<LeaveHousehold />
				</>
			) : null}
		</div>
	)
}

function RenameHouseholdForm({ name }: { name: string }) {
	const fetcher = useFetcher<typeof action>()

	const [form, fields] = useForm({
		id: 'rename-household',
		constraint: getZodConstraint(RenameSchema),
		lastResult: fetcher.data?.result,
		onValidate({ formData }) {
			return parseWithZod(formData, { schema: RenameSchema })
		},
		defaultValue: { name },
	})

	return (
		<fetcher.Form method="POST" {...getFormProps(form)}>
			<Field
				labelProps={{ htmlFor: fields.name.id, children: 'Household name' }}
				inputProps={getInputProps(fields.name, { type: 'text' })}
				errors={fields.name.errors}
			/>
			<ErrorList errors={form.errors} id={form.errorId} />
			<div className="mt-8">
				<StatusButton
					type="submit"
					name="intent"
					value="rename-household"
					status={
						fetcher.state !== 'idle' ? 'pending' : (form.status ?? 'idle')
					}
				>
					Rename
				</StatusButton>
			</div>
		</fetcher.Form>
	)
}

function MemberRow({
	member,
	isOwner,
	isCurrentUser,
}: {
	member: {
		id: string
		role: string
		user: { id: string; username: string; name: string | null; isDemo: boolean }
	}
	isOwner: boolean
	isCurrentUser: boolean
}) {
	const [confirming, setConfirming] = useState(false)
	const fetcher = useFetcher<typeof action>()
	const memberName = member.user.name ?? member.user.username
	const formId = `remove-member-${member.user.id}`
	// A removal that failed leaves the member here; the sheet goes.
	useEffect(() => {
		if (fetcher.state === 'idle' && fetcher.data) setConfirming(false)
	}, [fetcher.state, fetcher.data])

	return (
		<li className="flex items-center justify-between py-3">
			<div>
				<p className="text-item-name font-medium">
					{memberName}
					{isCurrentUser ? ' (you)' : ''}
				</p>
				<p className="text-muted-foreground text-label">
					{member.user.isDemo
						? formatMemberRole(member.role)
						: `@${member.user.username} · ${formatMemberRole(member.role)}`}
				</p>
			</div>
			{isOwner && !isCurrentUser ? (
				<fetcher.Form method="POST" id={formId}>
					<input type="hidden" name="targetUserId" value={member.user.id} />
					<StatusButton
						type="button"
						onClick={() => setConfirming(true)}
						variant="outline"
						size="sm"
						className="text-foreground-destructive hover:text-foreground-destructive"
						status={fetcher.state !== 'idle' ? 'pending' : 'idle'}
					>
						Remove
					</StatusButton>
					<ConfirmSheet
						open={confirming}
						onCancel={() => setConfirming(false)}
						title={`Remove ${memberName}?`}
						description="They’ll get a new Household with copies of their Recipes. This Household’s Recipes, Menus, Plan, Staples, and Shopping stay here."
						confirmLabel="Remove"
						formId={formId}
						name="intent"
						value="remove-member"
						pending={fetcher.state !== 'idle'}
					/>
				</fetcher.Form>
			) : null}
		</li>
	)
}

function InviteSection({
	invites,
}: {
	invites: Array<{
		id: string
		token: string
		expiresAt: Date
		createdAt: Date
	}>
}) {
	const createFetcher = useFetcher<typeof action>()
	const newToken = createFetcher.data?.inviteToken
	const openInvites = filterOpenInvites(invites, newToken)

	return (
		<div>
			<h3 className="text-recipe-section mb-4 font-serif font-medium">
				Invites
			</h3>

			<createFetcher.Form method="POST">
				<Button type="submit" name="intent" value="create-invite">
					<Icon name="plus" className="mr-1 size-3.5" />
					Generate invite link
				</Button>
			</createFetcher.Form>

			{newToken || openInvites.length > 0 ? (
				<div className="mt-6 flex flex-col gap-2">
					<p className="text-muted-foreground text-label font-semibold">
						Open invites
					</p>
					<div className="divide-border/40 border-border/40 divide-y border-y">
						{newToken ? (
							<div className="py-3">
								<p className="mb-2 text-base font-medium">
									Send this link to the person you’re inviting:
								</p>
								<CopyLinkButton token={newToken} />
							</div>
						) : null}
						{openInvites.map((invite) => (
							<InviteRow key={invite.id} invite={invite} />
						))}
					</div>
				</div>
			) : null}
		</div>
	)
}

/**
 * Copies or shares an invite link. The copy button reads "Copied" for two
 * seconds; when the browser refuses the copy, `failedUrl` holds the link to
 * show for copying by hand.
 */
function useCopyInviteLink(token: string) {
	const [copied, setCopied] = useState(false)
	const [failedUrl, setFailedUrl] = useState<string | null>(null)
	const [canShare, setCanShare] = useState(false)
	const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
	const { origin } = useRequestInfo()
	const url = `${origin}/household/join?token=${token}`
	useEffect(() => {
		setCanShare(
			typeof navigator !== 'undefined' && typeof navigator.share === 'function',
		)
		return () => clearTimeout(timer.current)
	}, [])

	async function copy() {
		clearTimeout(timer.current)
		try {
			await navigator.clipboard.writeText(url)
			setFailedUrl(null)
			setCopied(true)
			timer.current = setTimeout(() => setCopied(false), 2000)
		} catch {
			setCopied(false)
			setFailedUrl(url)
		}
	}

	async function share() {
		try {
			await navigator.share({
				title: 'Join my Quartermaster Household',
				url,
			})
		} catch (error) {
			if (error instanceof DOMException && error.name === 'AbortError') return
			try {
				await navigator.clipboard.writeText(url)
				setFailedUrl(null)
				toast.success('Copied invite link.')
			} catch {
				setFailedUrl(url)
			}
		}
	}

	return { url, copied, failedUrl, canShare, copy, share }
}

/** The invite link, selected, for copying by hand. */
function ManualCopyField({ url }: { url: string }) {
	const input = useRef<HTMLInputElement>(null)
	// Select once when shown; a re-render of the page must not take focus back.
	useEffect(() => {
		input.current?.focus()
		input.current?.select()
	}, [])
	return (
		<input
			ref={input}
			type="text"
			readOnly
			value={url}
			aria-label="Invite link"
			className="ph-no-capture bg-background min-h-11 w-full min-w-0 rounded border px-2 py-1 text-base"
			onFocus={(event) => event.currentTarget.select()}
		/>
	)
}

function CopyLinkButton({ token }: { token: string }) {
	const { url, copied, failedUrl, canShare, copy, share } =
		useCopyInviteLink(token)

	return (
		<div className="flex flex-col gap-2">
			<div className="flex min-w-0 flex-wrap items-center gap-2">
				{/* ph-no-capture keeps the token out of PostHog's click events,
				which record the clicked element's text. */}
				<code className="ph-no-capture bg-muted min-w-0 basis-full truncate rounded px-2 py-1 text-base sm:flex-1 sm:basis-0">
					{url}
				</code>
				<div className="flex shrink-0 gap-2">
					{canShare ? (
						<Button
							type="button"
							variant="outline"
							size="sm"
							onClick={() => void share()}
						>
							<Icon name="share" size="sm" />
							Share
						</Button>
					) : null}
					<Button
						type="button"
						variant="outline"
						size="sm"
						onClick={() => void copy()}
					>
						{copied ? 'Copied' : 'Copy'}
					</Button>
				</div>
			</div>
			{failedUrl ? <ManualCopyField url={failedUrl} /> : null}
		</div>
	)
}

function InviteRow({
	invite,
}: {
	invite: { id: string; token: string; expiresAt: Date; createdAt: Date }
}) {
	const [confirming, setConfirming] = useState(false)
	const fetcher = useFetcher<typeof action>()
	const formId = `revoke-invite-${invite.id}`
	const { copied, failedUrl, canShare, copy, share } = useCopyInviteLink(
		invite.token,
	)
	useEffect(() => {
		if (fetcher.state === 'idle' && fetcher.data) setConfirming(false)
	}, [fetcher.state, fetcher.data])

	return (
		<div className="flex flex-col gap-3 py-3 sm:flex-row sm:flex-wrap sm:items-center">
			<div className="min-w-0 flex-1">
				<p className="text-item-name font-medium">Invite link</p>
				<p className="text-muted-foreground text-label">
					Expires {new Date(invite.expiresAt).toLocaleDateString()}
				</p>
			</div>
			<div className="flex shrink-0 flex-wrap gap-2">
				{canShare ? (
					<Button
						type="button"
						variant="outline"
						size="sm"
						onClick={() => void share()}
					>
						<Icon name="share" size="sm" />
						Share
					</Button>
				) : null}
				<Button
					type="button"
					variant="outline"
					size="sm"
					onClick={() => void copy()}
				>
					{copied ? 'Copied' : 'Copy link'}
				</Button>
				<fetcher.Form method="POST" id={formId}>
					<input type="hidden" name="inviteId" value={invite.id} />
					<StatusButton
						type="button"
						onClick={() => setConfirming(true)}
						variant="outline"
						size="sm"
						className="text-foreground-destructive hover:text-foreground-destructive"
						status={fetcher.state !== 'idle' ? 'pending' : 'idle'}
					>
						Revoke
					</StatusButton>
					<ConfirmSheet
						open={confirming}
						onCancel={() => setConfirming(false)}
						title="Revoke this invite link?"
						description="Anyone with this link won’t be able to join."
						confirmLabel="Revoke"
						formId={formId}
						name="intent"
						value="revoke-invite"
						pending={fetcher.state !== 'idle'}
					/>
				</fetcher.Form>
			</div>
			{failedUrl ? (
				<div className="sm:basis-full">
					<ManualCopyField url={failedUrl} />
				</div>
			) : null}
		</div>
	)
}

function LeaveHousehold() {
	const [confirming, setConfirming] = useState(false)
	const fetcher = useFetcher<typeof action>()
	useEffect(() => {
		if (fetcher.state === 'idle' && fetcher.data) setConfirming(false)
	}, [fetcher.state, fetcher.data])

	return (
		<div>
			<h3 className="text-recipe-section mb-4 font-serif font-medium">
				Leave Household
			</h3>
			<p className="text-muted-foreground mb-4 text-base">
				You’ll get a new Household of your own. Your Recipes are copied to it,
				and this Household’s Recipes, Menus, Plan, Staples, and Shopping stay
				here.
			</p>
			<fetcher.Form method="POST" id="leave-household">
				<StatusButton
					type="button"
					onClick={() => setConfirming(true)}
					variant="outline"
					className="text-foreground-destructive hover:text-foreground-destructive"
					status={fetcher.state !== 'idle' ? 'pending' : 'idle'}
				>
					<Icon name="exit" className="size-3.5">
						Leave Household
					</Icon>
				</StatusButton>
				<ConfirmSheet
					open={confirming}
					onCancel={() => setConfirming(false)}
					title="Leave this Household?"
					description="Your Recipes are copied to a new Household; this Household’s Recipes, Menus, Plan, Staples, and Shopping stay here."
					confirmLabel="Leave Household"
					formId="leave-household"
					name="intent"
					value="leave-household"
					pending={fetcher.state !== 'idle'}
				/>
			</fetcher.Form>
		</div>
	)
}
