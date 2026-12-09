import { render } from '@react-email/components'
import { type ReactElement } from 'react'
import { z } from 'zod'
import { captureServerEvent } from './posthog.server.ts'

// What the provider says when it refuses a send. Its `message` is written for
// developers and may name the account or the key, so it goes to the log and
// never to the user.
const resendErrorSchema = z.object({
	name: z.string(),
	message: z.string(),
	// The SDK's own type allows null. The HTTP status stands in then.
	statusCode: z.number().nullish(),
})

/** The error a failed send returns: `message` is safe to show the user. */
type EmailError = { name: string; message: string; statusCode: number }

// Callers show `message` as a form error, so every error result carries one of
// these, or one of the timeout, network and `.invalid` messages in sendEmail.
const ADDRESS_REFUSED =
	'We couldn’t send email to this address. Check it and try again.'
const SEND_FAILED = 'We couldn’t send the email. Try again in a minute.'

/**
 * Whether the provider refused the recipient address itself. Resend reports
 * that as a `validation_error` (400, or 422 in older responses) whose message
 * names the `to` field. The same name also covers a bad key (400 or 401) and
 * an unverified sending account (403), so name and status alone aren't
 * enough. If the wording ever changes, the user gets the general message,
 * which blames nothing.
 */
function isAddressRefused(error: EmailError) {
	return (
		error.name === 'validation_error' &&
		(error.statusCode === 400 || error.statusCode === 422) &&
		error.message.includes('`to`')
	)
}

// Anything shaped like an email address, wherever it sits in a string. The
// domain has to end in a name of letters, so a version such as resend@4.0.0
// stays, and a sentence's closing period isn't taken for part of it.
const EMAIL_ADDRESS =
	/[^\s@<>()[\]{}"'`,;:]+@(?:[^\s@<>()[\]{}"'`,;:.]+\.)+\p{L}{2,}/gu

function redactEmailAddresses(text: string) {
	return text.replace(EMAIL_ADDRESS, '[email]')
}

/**
 * A response body in no shape the provider documents, described without its
 * values, which could hold an address or a key: its type, and an object's
 * top-level keys.
 */
function describeBody(body: unknown) {
	if (Array.isArray(body)) return { type: 'array', length: body.length }
	if (body === null) return { type: 'null' }
	if (typeof body === 'object') {
		return { type: 'object', keys: Object.keys(body).map(redactEmailAddresses) }
	}
	return { type: typeof body }
}

const resendSuccessSchema = z.object({
	id: z.string(),
})

const DEFAULT_TIMEOUT_MS = 10_000

// sendEmail returns error results instead of throwing, so nothing upstream
// (entry.server's handleError → console + PostHog) will ever see these
// failures. A provider outage would be invisible until users complain.
// Every error result must pass through here on its way out.
function reportEmailFailure(
	email: { to: string; subject: string },
	error: EmailError,
	{
		cause,
		httpStatus,
		providerName,
		providerMessage,
		body,
	}: {
		cause?: unknown
		httpStatus?: number
		providerName?: string
		providerMessage?: string
		body?: unknown
	} = {},
) {
	console.error('❌ Email send failed:', {
		// The domain is enough to spot a provider-side block; the address
		// itself stays out of the logs, and so does any address the provider
		// quotes back.
		toDomain: email.to.split('@').pop(),
		subject: email.subject,
		name: error.name,
		statusCode: error.statusCode,
		httpStatus,
		message: error.message,
		providerName:
			providerName === undefined
				? undefined
				: redactEmailAddresses(providerName),
		providerMessage:
			providerMessage === undefined
				? undefined
				: redactEmailAddresses(providerMessage),
		body: body === undefined ? undefined : describeBody(body),
		cause,
	})
	captureServerEvent('server', 'email_send_failed', {
		name: error.name,
		statusCode: error.statusCode,
	})
}

export async function sendEmail({
	react,
	...options
}: {
	to: string
	subject: string
} & (
	| { html: string; text: string; react?: never }
	| { react: ReactElement; html?: never; text?: never }
)) {
	// `.invalid` is reserved and no mail reaches it. Demo users have such
	// addresses, so a send to one stops here instead of failing at the
	// provider and being reported as an outage.
	if (/\.invalid$/i.test(options.to.trim())) {
		return {
			status: 'error',
			error: {
				name: 'EmailUndeliverable',
				message: 'This address can’t receive email.',
				statusCode: 422,
			},
		} as const
	}

	const from = 'hello@useqm.app'

	const email = {
		from,
		...options,
		...(react ? await renderReactEmail(react) : null),
	}

	// Dev convenience: with no key and no mocks, log the message instead of
	// sending it. Production never reaches this branch: `init()` refuses to
	// boot without the key unless MOCKS === 'true', the same comparison used
	// here and everywhere mocks are installed.
	if (!process.env.RESEND_API_KEY && process.env.MOCKS !== 'true') {
		console.error(`RESEND_API_KEY not set and we're not in mocks mode.`)
		console.error(
			`To send emails, set the RESEND_API_KEY environment variable.`,
		)
		console.error(`Would have sent the following email:`, JSON.stringify(email))
		return {
			status: 'success',
			data: { id: 'mocked' },
		} as const
	}

	// Resend applies no timeout of its own, so a stalled request would keep a
	// signup or password-reset action hanging for as long as the socket lives.
	// init() validates RESEND_TIMEOUT_MS as a positive integer; the guard here
	// also covers callers that never ran init() (tests, scripts), where a bad
	// value would otherwise become AbortSignal.timeout(0) or timeout(NaN).
	const rawTimeout = Number(process.env.RESEND_TIMEOUT_MS)
	const timeoutMs =
		Number.isInteger(rawTimeout) && rawTimeout > 0
			? rawTimeout
			: DEFAULT_TIMEOUT_MS

	let response: Response
	try {
		response = await fetch('https://api.resend.com/emails', {
			method: 'POST',
			body: JSON.stringify(email),
			headers: {
				Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
				'Content-Type': 'application/json',
			},
			signal: AbortSignal.timeout(timeoutMs),
		})
	} catch (error) {
		// Timeout, DNS failure, connection reset. Callers branch on `status`
		// and render `message` as a form error, so keep the message user-safe;
		// the transport detail (undici puts ENOTFOUND etc. on error.cause)
		// goes to the log via reportEmailFailure.
		const timedOut = error instanceof Error && error.name === 'TimeoutError'
		const resendError = {
			name: timedOut ? 'EmailTimeoutError' : 'EmailDeliveryError',
			message: timedOut
				? 'Sending the email took too long. Try again.'
				: 'We couldn’t reach the email service. Try again.',
			statusCode: timedOut ? 504 : 502,
		} satisfies EmailError
		reportEmailFailure(email, resendError, { cause: error })
		return { status: 'error', error: resendError } as const
	}

	let data: unknown
	try {
		data = await response.json()
	} catch (error) {
		// The request itself completed, so an unreadable body is not a delivery
		// failure. On a 2xx Resend has already accepted the message, and
		// reporting failure here would invite a retry that rotates the
		// verification code carried by the email that actually arrived.
		if (response.ok) {
			console.error(
				'⚠️ Email accepted by Resend but the response body was unreadable:',
				error,
			)
			return { status: 'success', data: { id: 'unconfirmed' } } as const
		}
		const resendError = {
			name: 'EmailDeliveryError',
			message: SEND_FAILED,
			statusCode: response.status,
		} satisfies EmailError
		reportEmailFailure(email, resendError, {
			httpStatus: response.status,
			// Only the name: on Node the parse error quotes the start of the body.
			cause: error instanceof Error ? error.name : typeof error,
		})
		return { status: 'error', error: resendError } as const
	}

	const parsedData = resendSuccessSchema.safeParse(data)
	if (response.ok && parsedData.success) {
		return {
			status: 'success',
			data: parsedData,
		} as const
	}

	// A 2xx that isn't a success is the provider's fault, not the request's.
	const failedStatus = response.ok ? 500 : response.status
	const parseResult = resendErrorSchema.safeParse(data)
	if (parseResult.success) {
		const refused = {
			...parseResult.data,
			statusCode: parseResult.data.statusCode ?? failedStatus,
		}
		const resendError = {
			name: refused.name,
			message: isAddressRefused(refused) ? ADDRESS_REFUSED : SEND_FAILED,
			statusCode: refused.statusCode,
		} satisfies EmailError
		reportEmailFailure(email, resendError, {
			httpStatus: response.status,
			providerMessage: refused.message,
		})
		return { status: 'error', error: resendError } as const
	}
	const unknownError = {
		name: 'UnknownError',
		message: SEND_FAILED,
		statusCode: failedStatus,
	} satisfies EmailError
	const fields: { name?: unknown; message?: unknown } =
		data !== null && typeof data === 'object' ? data : {}
	reportEmailFailure(email, unknownError, {
		httpStatus: response.status,
		providerName: typeof fields.name === 'string' ? fields.name : undefined,
		providerMessage:
			typeof fields.message === 'string' ? fields.message : undefined,
		body: data,
	})
	return { status: 'error', error: unknownError } as const
}

async function renderReactEmail(react: ReactElement) {
	const [html, text] = await Promise.all([
		render(react),
		render(react, { plainText: true }),
	])
	return { html, text }
}
