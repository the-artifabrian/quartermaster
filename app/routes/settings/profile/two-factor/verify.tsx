import { getFormProps, getInputProps, useForm } from '@conform-to/react'
import { getZodConstraint, parseWithZod } from '@conform-to/zod/v4'
import * as QRCode from 'qrcode'
import { useEffect, useRef, useState } from 'react'
import { data, redirect, Form, useNavigation } from 'react-router'
import { z } from 'zod'
import { ErrorList, OTPField } from '#app/components/forms.tsx'
import { Button } from '#app/components/ui/button.tsx'
import { StatusButton } from '#app/components/ui/status-button.tsx'
import { verifiedTimeKey } from '#app/routes/_auth/login.server.ts'
import { isCodeValid } from '#app/routes/_auth/verify.server.ts'
import { requireUserId } from '#app/utils/auth.server.ts'
import { prisma } from '#app/utils/db.server.ts'
import { getAppOrigin } from '#app/utils/app-origin.server.ts'
import { useIsPending } from '#app/utils/misc.tsx'
import { authSessionStorage } from '#app/utils/session.server.ts'
import { redirectWithToast } from '#app/utils/toast.server.ts'
import { getTOTPAuthUri } from '#app/utils/totp.server.ts'
import { type SettingsPageHandle } from '../../profile/_layout.tsx'
import { type Route } from './+types/verify.ts'
import { twoFAVerificationType } from './_layout.tsx'

export const handle: SettingsPageHandle = {
	pageTitle: 'Verify 2FA',
}

const CancelSchema = z.object({ intent: z.literal('cancel') })
const VerifySchema = z.object({
	intent: z.literal('verify'),
	code: z.string().min(6).max(6),
})

const ActionSchema = z.discriminatedUnion('intent', [
	CancelSchema,
	VerifySchema,
])

export const twoFAVerifyVerificationType = '2fa-verify'

export async function loader({ request }: Route.LoaderArgs) {
	const userId = await requireUserId(request)
	const verification = await prisma.verification.findUnique({
		where: {
			target_type: { type: twoFAVerifyVerificationType, target: userId },
		},
		select: {
			id: true,
			algorithm: true,
			secret: true,
			period: true,
			digits: true,
			expiresAt: true,
		},
	})
	if (
		!verification ||
		(verification.expiresAt && verification.expiresAt < new Date())
	) {
		return redirect('/settings/profile/two-factor')
	}
	const user = await prisma.user.findUniqueOrThrow({
		where: { id: userId },
		select: { email: true },
	})
	const issuer = new URL(getAppOrigin()).host
	const otpUri = getTOTPAuthUri({
		...verification,
		accountName: user.email,
		issuer,
	})
	const qrCode = await QRCode.toDataURL(otpUri)
	return { otpUri, qrCode }
}

export async function action({ request }: Route.ActionArgs) {
	const userId = await requireUserId(request)
	const formData = await request.formData()

	const submission = await parseWithZod(formData, {
		schema: () =>
			ActionSchema.superRefine(async (data, ctx) => {
				if (data.intent === 'cancel') return
				const codeIsValid = await isCodeValid({
					code: data.code,
					type: twoFAVerifyVerificationType,
					target: userId,
				})
				if (!codeIsValid) {
					ctx.addIssue({
						path: ['code'],
						code: z.ZodIssueCode.custom,
						message: `Invalid code`,
					})
					return z.NEVER
				}
			}),
		async: true,
	})

	if (submission.status !== 'success') {
		return data(
			{ result: submission.reply() },
			{ status: submission.status === 'error' ? 400 : 200 },
		)
	}

	switch (submission.value.intent) {
		case 'cancel': {
			await prisma.verification.deleteMany({
				where: { type: twoFAVerifyVerificationType, target: userId },
			})
			return redirect('/settings/profile/two-factor')
		}
		case 'verify': {
			const promoted = await prisma.$transaction(async (tx) => {
				const existing2FA = await tx.verification.findUnique({
					where: {
						target_type: { type: twoFAVerificationType, target: userId },
					},
					select: { id: true },
				})
				if (existing2FA) {
					await tx.verification.deleteMany({
						where: { type: twoFAVerifyVerificationType, target: userId },
					})
					return false
				}
				const { count } = await tx.verification.updateMany({
					where: {
						type: twoFAVerifyVerificationType,
						target: userId,
						OR: [{ expiresAt: { gt: new Date() } }, { expiresAt: null }],
					},
					data: { type: twoFAVerificationType, expiresAt: null },
				})
				return count === 1
			})
			if (!promoted) {
				return redirect('/settings/profile/two-factor')
			}
			const authSession = await authSessionStorage.getSession(
				request.headers.get('cookie'),
			)
			authSession.set(verifiedTimeKey, Date.now())
			return redirectWithToast(
				'/settings/profile/two-factor',
				{
					type: 'success',
					description: 'Two-factor authentication is on.',
				},
				{
					headers: {
						'set-cookie': await authSessionStorage.commitSession(authSession),
					},
				},
			)
		}
	}
}

export default function TwoFactorRoute({
	loaderData,
	actionData,
}: Route.ComponentProps) {
	const navigation = useNavigation()

	const isPending = useIsPending()
	const pendingIntent = isPending ? navigation.formData?.get('intent') : null

	const [form, fields] = useForm({
		id: 'verify-form',
		constraint: getZodConstraint(ActionSchema),
		lastResult: actionData?.result,
		onValidate({ formData }) {
			return parseWithZod(formData, { schema: ActionSchema })
		},
	})
	const lastSubmissionIntent = fields.intent.value

	const [copied, setCopied] = useState(false)
	const [copyFailed, setCopyFailed] = useState(false)
	const copyTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
	const manualInputRef = useRef<HTMLInputElement>(null)
	useEffect(() => () => clearTimeout(copyTimer.current), [])
	useEffect(() => {
		if (!copyFailed) return
		manualInputRef.current?.focus()
		manualInputRef.current?.select()
	}, [copyFailed])

	async function copySetupLink() {
		clearTimeout(copyTimer.current)
		try {
			await navigator.clipboard.writeText(loaderData.otpUri)
			setCopyFailed(false)
			setCopied(true)
			copyTimer.current = setTimeout(() => setCopied(false), 2000)
		} catch {
			setCopied(false)
			setCopyFailed(true)
		}
	}

	return (
		<div>
			<div className="flex flex-col items-center gap-4">
				{/* ph-no-capture keeps the secret out of PostHog's click events,
				which record the clicked element's text and attributes. */}
				<img
					alt="qr code"
					src={loaderData.qrCode}
					className="ph-no-capture size-56"
				/>
				<p className="text-base">
					Scan this QR code with your authenticator app.
				</p>
				<p className="text-muted-foreground text-base">
					If you can&apos;t scan it, copy this setup link into your app instead:
				</p>
				<div className="border-border/40 flex w-full max-w-md flex-col gap-2 border-y py-3">
					<div className="flex min-w-0 items-center gap-3">
						<code
							className="ph-no-capture text-muted-foreground min-w-0 flex-1 truncate text-sm"
							aria-label="One-time Password URI"
						>
							{loaderData.otpUri}
						</code>
						<Button
							type="button"
							variant="outline"
							size="sm"
							className="shrink-0"
							onClick={() => void copySetupLink()}
						>
							{copied ? 'Copied' : 'Copy setup link'}
						</Button>
						<span role="status" aria-live="polite" className="sr-only">
							{copied ? 'Setup link copied.' : ''}
						</span>
					</div>
					{copyFailed ? (
						<input
							ref={manualInputRef}
							type="text"
							readOnly
							value={loaderData.otpUri}
							aria-label="Setup link"
							className="ph-no-capture bg-background min-h-11 w-full min-w-0 rounded border px-2 py-1 text-base"
							onFocus={(event) => event.currentTarget.select()}
						/>
					) : null}
				</div>
				<p className="text-muted-foreground text-base">
					Then enter the code the app shows. From now on, logging in asks for a
					code too. If you lose the app, you lose access to your account.
				</p>
				<div className="flex w-full max-w-xs flex-col justify-center gap-4">
					<Form method="POST" {...getFormProps(form)} className="flex-1">
						<div className="flex items-center justify-center">
							<OTPField
								labelProps={{
									htmlFor: fields.code.id,
									children: 'Code',
								}}
								inputProps={{
									...getInputProps(fields.code, { type: 'text' }),
									autoFocus: true,
									autoComplete: 'one-time-code',
									inputMode: 'numeric',
								}}
								errors={fields.code.errors}
							/>
						</div>

						<div className="min-h-[36px] px-4 pt-1 pb-3">
							<ErrorList id={form.errorId} errors={form.errors} />
						</div>

						<StatusButton
							className="w-full"
							status={
								pendingIntent === 'verify'
									? 'pending'
									: lastSubmissionIntent === 'verify'
										? (form.status ?? 'idle')
										: 'idle'
							}
							type="submit"
							name="intent"
							value="verify"
						>
							Submit
						</StatusButton>
					</Form>
				</div>
			</div>
		</div>
	)
}
