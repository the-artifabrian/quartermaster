import { getFormProps, getInputProps, useForm } from '@conform-to/react'
import { getZodConstraint, parseWithZod } from '@conform-to/zod/v4'
import { data, redirect, Form, Link, useSearchParams } from 'react-router'
import { safeRedirect } from '#app/utils/safe-redirect.ts'
import { z } from 'zod'
import { CheckboxField, ErrorList, Field } from '#app/components/forms.tsx'
import { StatusButton } from '#app/components/ui/status-button.tsx'
import {
	checkIsCommonPassword,
	requireAnonymous,
	sessionKey,
	signup,
} from '#app/utils/auth.server.ts'
import { prisma } from '#app/utils/db.server.ts'
import { cn, useIsPending } from '#app/utils/misc.tsx'
import { shouldRememberSession } from '#app/utils/native-shell.server.ts'
import { USER_SIGNED_UP } from '#app/utils/posthog-events.ts'
import { captureServerEvent } from '#app/utils/posthog.server.ts'
import { useIsNativeShell } from '#app/utils/request-info.ts'
import { authSessionStorage } from '#app/utils/session.server.ts'
import { redirectWithToast } from '#app/utils/toast.server.ts'
import {
	NameSchema,
	PasswordAndConfirmPasswordSchema,
	UsernameSchema,
} from '#app/utils/user-validation.ts'
import { verifySessionStorage } from '#app/utils/verification.server.ts'
import { type Route } from './+types/index.ts'
import {
	signedOutAlignClass,
	signedOutColumnClass,
	signedOutLeadClass,
	signedOutMainActionClass,
	signedOutPageClass,
	SignedOutTitle,
} from '../+signed-out.tsx'
import { getOnboardingEmail } from './onboarding-email.server.ts'

const SignupFormSchema = z
	.object({
		username: UsernameSchema,
		name: NameSchema,
		agreeToTermsOfServiceAndPrivacyPolicy: z.boolean({
			error: (issue) =>
				issue.input === undefined
					? 'Agree to the Terms of Service and Privacy Policy to carry on'
					: undefined,
		}),
		remember: z.boolean().optional(),
		redirectTo: z.string().optional(),
	})
	.and(PasswordAndConfirmPasswordSchema)

async function requireOnboardingEmail(request: Request) {
	await requireAnonymous(request)
	const verifySession = await verifySessionStorage.getSession(
		request.headers.get('cookie'),
	)
	const email = getOnboardingEmail(verifySession)
	if (!email) throw redirect('/signup')
	return email
}

export async function loader({ request }: Route.LoaderArgs) {
	const email = await requireOnboardingEmail(request)
	return { email }
}

export async function action({ request }: Route.ActionArgs) {
	const email = await requireOnboardingEmail(request)
	const formData = await request.formData()
	const submission = await parseWithZod(formData, {
		schema: (intent) =>
			SignupFormSchema.superRefine(async (data, ctx) => {
				const existingUser = await prisma.user.findUnique({
					where: { username: data.username },
					select: { id: true },
				})
				if (existingUser) {
					ctx.addIssue({
						path: ['username'],
						code: z.ZodIssueCode.custom,
						message: 'That username is taken. Try another.',
					})
					return
				}
				const isCommonPassword = await checkIsCommonPassword(data.password)
				if (isCommonPassword) {
					ctx.addIssue({
						path: ['password'],
						code: 'custom',
						message: 'That password is too common. Try another.',
					})
				}
			}).transform(async (data) => {
				if (intent !== null) return { ...data, session: null }

				const session = await signup({ ...data, email })
				return { ...data, session }
			}),
		async: true,
	})

	if (submission.status !== 'success' || !submission.value.session) {
		return data(
			{
				result: submission.reply({
					hideFields: ['password', 'confirmPassword'],
				}),
			},
			{ status: submission.status === 'error' ? 400 : 200 },
		)
	}

	const { session, remember, redirectTo } = submission.value

	captureServerEvent(session.userId, USER_SIGNED_UP, { method: 'email' })

	const authSession = await authSessionStorage.getSession()
	authSession.set(sessionKey, session.id)
	const verifySession = await verifySessionStorage.getSession()
	const headers = new Headers()
	headers.append(
		'set-cookie',
		await authSessionStorage.commitSession(authSession, {
			expires: shouldRememberSession(request, remember ?? false)
				? session.expirationDate
				: undefined,
		}),
	)
	headers.append(
		'set-cookie',
		await verifySessionStorage.destroySession(verifySession),
	)

	return redirectWithToast(
		safeRedirect(redirectTo, '/recipes'),
		{
			description: 'Your account is ready.',
		},
		{ headers },
	)
}

export const meta: Route.MetaFunction = () => {
	return [{ title: 'Set up your account | Quartermaster' }]
}

export default function OnboardingRoute({
	loaderData,
	actionData,
}: Route.ComponentProps) {
	const isPending = useIsPending()
	const [searchParams] = useSearchParams()
	const redirectTo = searchParams.get('redirectTo')
	// The iOS app always remembers the login; the server enforces it.
	const isNativeShell = useIsNativeShell()

	const [form, fields] = useForm({
		id: 'onboarding-form',
		constraint: getZodConstraint(SignupFormSchema),
		defaultValue: { redirectTo },
		lastResult: actionData?.result,
		onValidate({ formData }) {
			return parseWithZod(formData, { schema: SignupFormSchema })
		},
		shouldRevalidate: 'onBlur',
	})

	return (
		<div
			className={cn(
				'container flex min-h-full flex-col justify-center pt-20 pb-32',
				signedOutPageClass,
			)}
		>
			<div className={cn('mx-auto w-full max-w-lg', signedOutColumnClass)}>
				<div
					className={cn(
						'phone:gap-2 flex flex-col gap-3 text-center',
						signedOutAlignClass,
					)}
				>
					<SignedOutTitle>Set up your account</SignedOutTitle>
					<p
						className={cn('text-muted-foreground text-lg', signedOutLeadClass)}
					>
						Signing up as {/* A long address breaks inside the column. */}
						<span className="text-foreground phone:wrap-anywhere">
							{loaderData.email}
						</span>
					</p>
				</div>
				<div className="phone:h-6 h-8" />
				<Form
					method="POST"
					className="phone:max-w-none mx-auto max-w-sm min-w-full space-y-4 sm:min-w-[368px]"
					{...getFormProps(form)}
				>
					<Field
						labelProps={{ htmlFor: fields.name.id, children: 'Name' }}
						inputProps={{
							...getInputProps(fields.name, { type: 'text' }),
							autoComplete: 'name',
						}}
						errors={fields.name.errors}
					/>
					<Field
						labelProps={{ htmlFor: fields.username.id, children: 'Username' }}
						inputProps={{
							...getInputProps(fields.username, { type: 'text' }),
							autoComplete: 'username',
							className: 'lowercase',
						}}
						errors={fields.username.errors}
					/>
					<Field
						labelProps={{ htmlFor: fields.password.id, children: 'Password' }}
						inputProps={{
							...getInputProps(fields.password, { type: 'password' }),
							autoComplete: 'new-password',
						}}
						errors={fields.password.errors}
					/>

					<Field
						labelProps={{
							htmlFor: fields.confirmPassword.id,
							children: 'Confirm password',
						}}
						inputProps={{
							...getInputProps(fields.confirmPassword, { type: 'password' }),
							autoComplete: 'new-password',
						}}
						errors={fields.confirmPassword.errors}
					/>

					<CheckboxField
						className="pt-2"
						labelProps={{
							htmlFor: fields.agreeToTermsOfServiceAndPrivacyPolicy.id,
							children: (
								<>
									I agree to the{' '}
									<Link
										to="/tos"
										target="_blank"
										rel="noopener noreferrer"
										onClick={(e) => e.stopPropagation()}
										className="text-primary underline underline-offset-4"
									>
										Terms of Service
									</Link>{' '}
									and{' '}
									<Link
										to="/privacy"
										target="_blank"
										rel="noopener noreferrer"
										onClick={(e) => e.stopPropagation()}
										className="text-primary underline underline-offset-4"
									>
										Privacy Policy
									</Link>
								</>
							),
						}}
						buttonProps={getInputProps(
							fields.agreeToTermsOfServiceAndPrivacyPolicy,
							{ type: 'checkbox' },
						)}
						errors={fields.agreeToTermsOfServiceAndPrivacyPolicy.errors}
					/>
					{isNativeShell ? null : (
						<CheckboxField
							labelProps={{
								htmlFor: fields.remember.id,
								children: 'Remember me',
							}}
							buttonProps={getInputProps(fields.remember, {
								type: 'checkbox',
							})}
							errors={fields.remember.errors}
						/>
					)}

					<input {...getInputProps(fields.redirectTo, { type: 'hidden' })} />
					<ErrorList errors={form.errors} id={form.errorId} />

					<div className="phone:mt-4 mt-8 flex items-center justify-between gap-6">
						<StatusButton
							className={cn('w-full', signedOutMainActionClass)}
							status={isPending ? 'pending' : (form.status ?? 'idle')}
							type="submit"
							disabled={isPending}
						>
							Finish setup
						</StatusButton>
					</div>
				</Form>
			</div>
		</div>
	)
}
