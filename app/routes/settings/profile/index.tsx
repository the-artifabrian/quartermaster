import { invariantResponse } from '@epic-web/invariant'
import { type SEOHandle } from '@nasa-gcn/remix-seo'
import { useIsDemo } from '#app/components/demo.tsx'
import { type NavBarHandle } from '#app/components/nav-bar.tsx'
import { useEffect, useState } from 'react'
import { data, Form, useFetcher } from 'react-router'
import { ConfirmSheet } from '#app/components/ui/confirm-sheet.tsx'
import { Icon } from '#app/components/ui/icon.tsx'
import { StatusButton } from '#app/components/ui/status-button.tsx'
import { Switch } from '#app/components/ui/switch.tsx'
import { ThemeSwitch } from '#app/routes/resources/theme-switch.tsx'
import {
	type AccountDeletionOutcome,
	deleteAccount,
	getAccountDeletionOutcome,
} from '#app/utils/account-deletion.server.ts'
import { requireRecentVerification } from '#app/routes/_auth/verify.server.ts'
import {
	endSessionCookies,
	requireUserId,
	sessionKey,
} from '#app/utils/auth.server.ts'
import { prisma } from '#app/utils/db.server.ts'
import { cn } from '#app/utils/misc.tsx'
import { useIsNativeShell, useRequestInfo } from '#app/utils/request-info.ts'
import { authSessionStorage } from '#app/utils/session.server.ts'
import { getUserTier } from '#app/utils/subscription.server.ts'
import {
	createToastHeaders,
	redirectWithToast,
} from '#app/utils/toast.server.ts'
import {
	getKeepAwakePreference,
	setKeepAwakePreference,
} from '#app/utils/wake-lock.ts'
import { type Route } from './+types/index.ts'
import { twoFAVerificationType } from './two-factor/_layout.tsx'
import { PushLink } from '#app/components/push-link.tsx'

// Settings is a tab: on a phone it has no Back, and its pages go back to it.
export const handle: SEOHandle & NavBarHandle = {
	getSitemapEntries: () => null,
	nav: null,
}

const signOutOfSessionsActionIntent = 'sign-out-of-sessions'
const deleteDataActionIntent = 'delete-data'

export async function loader({ request }: Route.LoaderArgs) {
	const userId = await requireUserId(request)
	const user = await prisma.user.findUniqueOrThrow({
		where: { id: userId },
		select: {
			id: true,
			name: true,
			username: true,
			email: true,
			_count: {
				select: {
					sessions: {
						where: {
							expirationDate: { gt: new Date() },
						},
					},
				},
			},
		},
	})

	const twoFactorVerification = await prisma.verification.findUnique({
		select: { id: true },
		where: { target_type: { type: twoFAVerificationType, target: userId } },
	})

	const [tierInfo, deletionOutcome] = await Promise.all([
		getUserTier(userId),
		getAccountDeletionOutcome(userId),
	])

	return {
		user,
		isTwoFactorEnabled: Boolean(twoFactorVerification),
		tierInfo,
		deletionOutcome,
	}
}

type ProfileActionArgs = {
	request: Request
	userId: string
	formData: FormData
}

export async function action({ request }: Route.ActionArgs) {
	const userId = await requireUserId(request)
	const formData = await request.formData()
	const intent = formData.get('intent')
	switch (intent) {
		case signOutOfSessionsActionIntent: {
			return signOutOfSessionsAction({ request, userId, formData })
		}
		case deleteDataActionIntent: {
			return deleteDataAction({ request, userId, formData })
		}
		default: {
			throw new Response(`Invalid intent "${intent}"`, { status: 400 })
		}
	}
}

export default function SettingsIndex({ loaderData }: Route.ComponentProps) {
	const { user, tierInfo } = loaderData
	const requestInfo = useRequestInfo()
	// The iOS app may not point at buying Pro (ADR 0001): the row shows the
	// tier but links nowhere and says nothing about subscribing.
	const isNativeShell = useIsNativeShell()
	const tierLabel = tierInfo.isProActive ? 'Pro' : 'Free'
	// The demo can't change the account or the Household, or restore a backup
	// (the server refuses those too), so their rows aren't offered.
	const isDemo = useIsDemo()
	const avatar = (
		<div
			className="bg-primary-tint text-primary flex size-16 shrink-0 items-center justify-center rounded-full text-xl font-bold"
			aria-hidden="true"
		>
			{(user.name ?? user.username).charAt(0).toUpperCase()}
		</div>
	)

	return (
		<div className="wide:gap-8 flex flex-col gap-6">
			{isDemo ? (
				<div className="bg-muted/40 flex items-center gap-4 rounded-lg p-4">
					{avatar}
					<p className="text-item-name min-w-0 flex-1 truncate font-medium">
						{user.name ?? user.username}
					</p>
				</div>
			) : (
				<PushLink
					to="edit"
					className="bg-muted/40 hover:bg-muted/60 flex items-center gap-4 rounded-lg p-4 transition-colors"
				>
					{avatar}
					<div className="min-w-0 flex-1">
						<p className="text-item-name truncate font-medium">
							{user.name ?? user.username}
						</p>
						<p className="text-muted-foreground text-label truncate">
							{user.email}
						</p>
					</div>
					<Icon
						name="chevron-right"
						className="text-muted-foreground size-5 shrink-0"
					/>
				</PushLink>
			)}

			<SettingsSection label="General">
				{isDemo ? null : (
					<SettingsRow to="household" icon="home" label="Household" />
				)}
				<SettingsRow
					to={isNativeShell ? undefined : '/upgrade'}
					icon="sparkles"
					label={isNativeShell ? 'Tier' : 'Subscription'}
					badge={
						<span
							className={cn(
								'text-label rounded-full px-2 py-0.5 font-medium',
								tierInfo.isProActive
									? 'bg-primary-tint text-primary'
									: 'bg-muted text-muted-foreground',
							)}
						>
							{tierLabel}
						</span>
					}
				/>
				<SettingsRow icon="sun" label="Theme">
					<ThemeSwitch userPreference={requestInfo.userPrefs.theme} />
				</SettingsRow>
				<SettingsRow icon="timer" label="Keep screen awake while cooking">
					<KeepAwakeSwitch />
				</SettingsRow>
			</SettingsSection>

			{isDemo ? (
				<p className="text-muted-foreground wide:px-0 px-1 text-base">
					Account, Household and backup restore are off in the demo.
				</p>
			) : (
				<SettingsSection label="Account">
					<SettingsRow
						to="change-email"
						icon="envelope-closed"
						label="Email"
						value={user.email}
					/>
					<SettingsRow to="password" icon="dots-horizontal" label="Password" />
					<SettingsRow
						to="two-factor"
						icon={loaderData.isTwoFactorEnabled ? 'lock-closed' : 'lock-open-1'}
						label="Two-factor auth"
						value={loaderData.isTwoFactorEnabled ? 'On' : 'Off'}
					/>
					<SettingsRow to="passkeys" icon="passkey" label="Passkeys" />
				</SettingsSection>
			)}

			<SettingsSection label="Data">
				{isDemo ? null : (
					<SettingsRow to="import" icon="upload" label="Import data" />
				)}
				<SettingsRow
					href="/resources/export-all-data"
					download
					icon="download"
					label="Export all data"
				/>
				<SettingsRow
					href="/resources/export-recipes"
					download
					icon="download"
					label="Export Recipes"
				/>
			</SettingsSection>

			<SettingsSection>
				<Form action="/logout" method="POST">
					<button
						type="submit"
						className={cn(
							'hover:bg-muted/60 flex min-h-[44px] w-full items-center gap-3 px-4 py-3 text-left transition-colors',
							settingsRowWide,
						)}
					>
						<Icon
							name="exit"
							className="text-muted-foreground size-5 shrink-0"
						/>
						<span className="text-item-name font-medium">Log out</span>
					</button>
				</Form>
			</SettingsSection>

			{/* Danger Zone. A demo has one session, and Log out already
			    deletes it. */}
			{isDemo ? null : (
				<SettingsSection>
					<SignOutOfSessions loaderData={loaderData} />
					<div className="px-4 py-3">
						<DeleteData outcome={loaderData.deletionOutcome} />
					</div>
				</SettingsSection>
			)}
		</div>
	)
}

function KeepAwakeSwitch() {
	// Device-local preference (localStorage), read after mount to avoid an SSR
	// mismatch, like the recipe page's Metric toggle.
	const [enabled, setEnabled] = useState(true)
	const [hydrated, setHydrated] = useState(false)
	useEffect(() => {
		setEnabled(getKeepAwakePreference())
		setHydrated(true)
	}, [])

	function handleChange(next: boolean) {
		setKeepAwakePreference(next)
		setEnabled(next)
	}

	return (
		<Switch
			checked={enabled}
			onCheckedChange={handleChange}
			aria-label="Keep screen awake while a Recipe is open"
			disabled={!hydrated}
		/>
	)
}

/** From 768px every row is 56px, a Staple row's height, whatever it holds. */
const settingsRowWide = 'wide:min-h-14 wide:py-1.5'

function SettingsSection({
	label,
	children,
}: {
	label?: string
	children: React.ReactNode
}) {
	return (
		<div>
			{label ? (
				<h3 className="text-muted-foreground text-label wide:mb-2 wide:px-0 mb-1.5 px-1 font-semibold">
					{label}
				</h3>
			) : null}
			<div className="bg-muted/40 divide-border/50 divide-y overflow-hidden rounded-lg">
				{children}
			</div>
		</div>
	)
}

type IconName = React.ComponentProps<typeof Icon>['name']

function SettingsRow({
	to,
	href,
	download,
	icon,
	label,
	value,
	badge,
	children,
}: {
	to?: string
	href?: string
	download?: boolean
	icon: IconName
	label: string
	value?: string
	badge?: React.ReactNode
	children?: React.ReactNode
}) {
	const content = (
		<>
			<Icon name={icon} className="text-muted-foreground size-5 shrink-0" />
			<span className="text-item-name min-w-0 flex-1 font-medium">{label}</span>
			{value ? (
				<span className="text-muted-foreground max-w-[40%] truncate text-base">
					{value}
				</span>
			) : null}
			{badge}
			{children}
			{(to || (href && !download)) && !children ? (
				<Icon
					name="chevron-right"
					className="text-muted-foreground size-4 shrink-0"
				/>
			) : null}
		</>
	)

	const className = cn(
		'hover:bg-muted/60 flex min-h-[44px] items-center gap-3 px-4 py-3 transition-colors',
		settingsRowWide,
	)

	if (to) {
		return (
			<PushLink to={to} className={className}>
				{content}
			</PushLink>
		)
	}

	if (href) {
		return (
			<a href={href} download={download} className={className}>
				{content}
			</a>
		)
	}

	return <div className={className}>{content}</div>
}

async function signOutOfSessionsAction({ request, userId }: ProfileActionArgs) {
	const authSession = await authSessionStorage.getSession(
		request.headers.get('cookie'),
	)
	const sessionId = authSession.get(sessionKey)
	invariantResponse(
		sessionId,
		'You must be authenticated to sign out of other sessions',
	)
	await prisma.session.deleteMany({
		where: {
			userId,
			id: { not: sessionId },
		},
	})
	return data({ status: 'success' } as const, {
		headers: await createToastHeaders({
			type: 'success',
			description: 'Logged out of other sessions.',
		}),
	})
}

function SignOutOfSessions({
	loaderData,
}: {
	loaderData: Route.ComponentProps['loaderData']
}) {
	const [confirming, setConfirming] = useState(false)
	const fetcher = useFetcher<typeof signOutOfSessionsAction>()
	const otherSessionsCount = loaderData.user._count.sessions - 1
	const otherSessions = `${otherSessionsCount} other session${otherSessionsCount === 1 ? '' : 's'}`
	const pending = fetcher.state !== 'idle'
	// Done: the sheet goes, and the toast says so.
	useEffect(() => {
		if (fetcher.state === 'idle' && fetcher.data) setConfirming(false)
	}, [fetcher.state, fetcher.data])

	return (
		<>
			{otherSessionsCount ? (
				<fetcher.Form
					method="POST"
					id="sign-out-other-sessions"
					className="px-4 py-3"
				>
					<StatusButton
						type="button"
						onClick={() => setConfirming(true)}
						variant="outline"
						status={pending ? 'pending' : (fetcher.data?.status ?? 'idle')}
						className="w-full text-base"
						size="sm"
					>
						<Icon name="avatar" className="size-3.5">
							Log out of {otherSessions}
						</Icon>
					</StatusButton>
					<ConfirmSheet
						open={confirming}
						onCancel={() => setConfirming(false)}
						title={`Log out of ${otherSessions}?`}
						description="Those devices will need to log in again."
						confirmLabel="Log out"
						formId="sign-out-other-sessions"
						name="intent"
						value={signOutOfSessionsActionIntent}
						pending={pending}
					/>
				</fetcher.Form>
			) : null}
		</>
	)
}

async function deleteDataAction({ request, userId }: ProfileActionArgs) {
	await requireRecentVerification(request)
	await deleteAccount(userId)
	return redirectWithToast(
		'/',
		{
			type: 'success',
			title: 'Account deleted',
			description: 'Your account has been deleted',
		},
		{ headers: await endSessionCookies(request) },
	)
}

function DeleteData({ outcome }: { outcome: AccountDeletionOutcome }) {
	const [confirming, setConfirming] = useState(false)
	const fetcher = useFetcher<typeof deleteDataAction>()
	const consequence =
		outcome.kind === 'household-stays'
			? `Your Recipes and Shopping stay with ${outcome.heirName}.`
			: `This deletes the Household and everything in it: Recipes, Menus, Plan, Staples and Shopping.`

	return (
		<div>
			<fetcher.Form method="POST" id="delete-account">
				<StatusButton
					type="button"
					onClick={() => setConfirming(true)}
					aria-describedby="delete-account-outcome"
					variant="destructive"
					status={fetcher.state !== 'idle' ? 'pending' : 'idle'}
					className="w-full text-base"
					size="sm"
				>
					<Icon name="trash" className="size-3.5">
						Delete my account
					</Icon>
				</StatusButton>
				<ConfirmSheet
					open={confirming}
					onCancel={() => setConfirming(false)}
					title="Delete your account?"
					description={consequence}
					confirmLabel="Delete account"
					formId="delete-account"
					name="intent"
					value={deleteDataActionIntent}
					pending={fetcher.state !== 'idle'}
				/>
			</fetcher.Form>
			<p
				id="delete-account-outcome"
				className="text-muted-foreground text-label mt-2"
			>
				{consequence}
			</p>
		</div>
	)
}
