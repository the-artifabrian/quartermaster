import { HttpResponse, delay, http } from 'msw'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { server } from '#tests/setup/mocks-setup.ts'
import { consoleError } from '#tests/setup/setup-test-env.ts'
import { sendEmail } from './email.server.ts'
import { init } from './env.server.ts'

const RESEND_URL = 'https://api.resend.com/emails'

const message = {
	to: 'sam@example.com',
	subject: 'Verify your email',
	html: '<p>otp</p>',
	text: 'otp',
}

// Production boot also requires APP_ORIGIN and a non-placeholder
// SESSION_SECRET; set both so these tests are only about the email settings.
beforeEach(() => {
	vi.stubEnv('APP_ORIGIN', 'https://app.example')
	vi.stubEnv('SESSION_SECRET', 'test-production-session-secret-value')
})

afterEach(() => {
	vi.unstubAllEnvs()
})

test('production boot fails when the email key is missing', () => {
	consoleError.mockImplementation(() => {})
	vi.stubEnv('NODE_ENV', 'production')
	vi.stubEnv('RESEND_API_KEY', '')
	vi.stubEnv('MOCKS', '')

	expect(() => init()).toThrow(/invalid environment variables/i)
	expect(consoleError).toHaveBeenCalledWith(
		expect.stringContaining('Invalid environment variables'),
		expect.objectContaining({
			RESEND_API_KEY: expect.arrayContaining([
				expect.stringMatching(/required in production/i),
			]),
		}),
	)
})

test('MOCKS=false does not bypass the production email-key requirement', () => {
	// Truthiness would treat the string 'false' as mocks-on; only the exact
	// value 'true' may excuse a missing key, matching index.ts's gate.
	consoleError.mockImplementation(() => {})
	vi.stubEnv('NODE_ENV', 'production')
	vi.stubEnv('RESEND_API_KEY', '')
	vi.stubEnv('MOCKS', 'false')

	expect(() => init()).toThrow(/invalid environment variables/i)
})

test('production boot succeeds when the email key is present', () => {
	vi.stubEnv('NODE_ENV', 'production')
	vi.stubEnv('RESEND_API_KEY', 're_test_key')
	vi.stubEnv('MOCKS', '')

	expect(() => init()).not.toThrow()
})

test('a missing email key outside production still boots', () => {
	vi.stubEnv('NODE_ENV', 'development')
	vi.stubEnv('RESEND_API_KEY', '')
	vi.stubEnv('MOCKS', '')

	expect(() => init()).not.toThrow()
})

test('mock mode boots in production without the key', () => {
	vi.stubEnv('NODE_ENV', 'production')
	vi.stubEnv('RESEND_API_KEY', '')
	vi.stubEnv('MOCKS', 'true')

	expect(() => init()).not.toThrow()
})

test('an empty RESEND_TIMEOUT_MS is treated as unset', () => {
	// '' is the .env convention for unused optional vars — it must not become
	// Number('') === 0, i.e. a timeout that aborts every send instantly.
	vi.stubEnv('NODE_ENV', 'production')
	vi.stubEnv('RESEND_API_KEY', 're_test_key')
	vi.stubEnv('RESEND_TIMEOUT_MS', '')

	expect(() => init()).not.toThrow()
})

test('a non-numeric RESEND_TIMEOUT_MS fails the boot', () => {
	consoleError.mockImplementation(() => {})
	vi.stubEnv('NODE_ENV', 'development')
	vi.stubEnv('RESEND_TIMEOUT_MS', '10s')

	expect(() => init()).toThrow(/invalid environment variables/i)
	expect(consoleError).toHaveBeenCalledWith(
		expect.stringContaining('Invalid environment variables'),
		expect.objectContaining({
			RESEND_TIMEOUT_MS: expect.arrayContaining([
				expect.stringMatching(/whole number of milliseconds/i),
			]),
		}),
	)
})

test('sendEmail falls back to the default timeout on a bad value', async () => {
	// init() rejects these at boot, but sendEmail must never turn a value that
	// slipped through (tests, scripts) into AbortSignal.timeout(0).
	vi.stubEnv('RESEND_TIMEOUT_MS', '0')

	const result = await sendEmail(message)

	expect(result.status).toBe('success')
})

test('a hung provider request times out as an error result', async () => {
	consoleError.mockImplementation(() => {})
	vi.stubEnv('RESEND_TIMEOUT_MS', '50')
	server.use(
		http.post(RESEND_URL, async () => {
			await delay(5000)
			return HttpResponse.json({ id: 'never-arrives' })
		}),
	)

	const result = await sendEmail(message)

	expect(result.status).toBe('error')
	// Narrowing for the error branch — success has no `error`.
	if (result.status !== 'error') throw new Error('expected an error result')
	expect(result.error.name).toBe('EmailTimeoutError')
	expect(result.error.statusCode).toBe(504)
	// User-facing copy: no configured-timeout value, no transport internals.
	expect(result.error.message).toMatch(/took too long/i)
	expect(result.error.message).not.toMatch(/\d+\s*ms/i)
	// The failure must still reach the logs — callers render the result
	// instead of throwing, so this is the only trace of a provider outage.
	expect(consoleError).toHaveBeenCalledWith(
		expect.stringContaining('Email send failed'),
		expect.objectContaining({ name: 'EmailTimeoutError' }),
	)
})

test('a network failure is an error result, not a thrown exception', async () => {
	consoleError.mockImplementation(() => {})
	server.use(http.post(RESEND_URL, () => HttpResponse.error()))

	const result = await sendEmail(message)

	expect(result.status).toBe('error')
	if (result.status !== 'error') throw new Error('expected an error result')
	expect(result.error.name).toBe('EmailDeliveryError')
	expect(result.error.statusCode).toBe(502)
	// The raw undici text ('fetch failed') is diagnostic, not user-facing.
	expect(result.error.message).not.toMatch(/fetch failed/i)
	expect(consoleError).toHaveBeenCalledWith(
		expect.stringContaining('Email send failed'),
		expect.objectContaining({ name: 'EmailDeliveryError' }),
	)
})

test('a 2xx with an unreadable body still reports success', async () => {
	// Resend accepted the message; claiming failure would invite a retry that
	// rotates the verification code carried by the email that arrived.
	consoleError.mockImplementation(() => {})
	server.use(
		http.post(
			RESEND_URL,
			() => new HttpResponse('<html>gateway page</html>', { status: 200 }),
		),
	)

	const result = await sendEmail(message)

	expect(result.status).toBe('success')
})

test('a non-2xx with an unreadable body keeps the real HTTP status', async () => {
	consoleError.mockImplementation(() => {})
	server.use(
		http.post(
			RESEND_URL,
			() => new HttpResponse('<html>rate limited</html>', { status: 429 }),
		),
	)

	const result = await sendEmail(message)

	expect(result.status).toBe('error')
	if (result.status !== 'error') throw new Error('expected an error result')
	expect(result.error.name).toBe('EmailDeliveryError')
	// A rate limit must stay distinguishable from a DNS failure.
	expect(result.error.statusCode).toBe(429)
	expect(result.error.message).toBe(SEND_FAILED)
})

const ADDRESS_REFUSED =
	'We couldn’t send email to this address. Check it and try again.'
const SEND_FAILED = 'We couldn’t send the email. Try again in a minute.'

async function sendAgainst(
	status: number,
	body: Record<string, unknown> | string,
) {
	consoleError.mockImplementation(() => {})
	server.use(http.post(RESEND_URL, () => HttpResponse.json(body, { status })))
	const result = await sendEmail(message)
	if (result.status !== 'error') throw new Error('expected an error result')
	return result.error
}

const badTo = {
	name: 'validation_error',
	message:
		'Invalid `to` field. The email address needs to follow the `email@example.com` or `Name <email@example.com>` format.',
}

test.each([
	['422', 422],
	['400', 400],
])(
	'a recipient address the provider refuses (%s) asks the user to check it',
	async (_label, status) => {
		const error = await sendAgainst(status, { ...badTo, statusCode: status })

		expect(error.message).toBe(ADDRESS_REFUSED)
		expect(error.name).toBe('validation_error')
		expect(error.statusCode).toBe(status)
	},
)

test.each([
	[
		'an invalid key, which shares the address error’s name',
		401,
		{ name: 'validation_error', message: 'API key is invalid' },
	],
	[
		'an invalid key reported as 400',
		400,
		{ name: 'validation_error', message: 'API key is invalid' },
	],
	[
		'another field the provider refuses',
		422,
		{ name: 'validation_error', message: 'Invalid `from` field.' },
	],
	[
		'an unverified sending account',
		403,
		{
			name: 'validation_error',
			message:
				'You can only send testing emails to your own email address (owner@example.com).',
		},
	],
	[
		'an unverified sending account whose message names the `to` field',
		403,
		{
			name: 'validation_error',
			message:
				'Testing emails can only go to your own address. Change the `to` field or verify a domain.',
		},
	],
	[
		'a missing field that the message names as `to`',
		422,
		{ name: 'missing_required_field', message: 'Missing `to` field.' },
	],
	[
		'a suspended key',
		403,
		{ name: 'suspended_api_key', message: 'This API key is suspended' },
	],
	[
		'a missing key',
		401,
		{ name: 'missing_api_key', message: 'Missing API key' },
	],
	[
		'a rate limit',
		429,
		{ name: 'rate_limit_exceeded', message: 'Too many requests.' },
	],
	[
		'a used-up daily quota',
		429,
		{
			name: 'daily_quota_exceeded',
			message: 'You have reached your daily quota.',
		},
	],
	[
		'a provider error',
		500,
		{ name: 'application_error', message: 'An unexpected error occurred.' },
	],
	[
		'a provider outage',
		503,
		{ name: 'service_unavailable', message: 'The API is unavailable.' },
	],
])(
	'%s never blames the address and keeps its name and status',
	async (_label, status, body) => {
		const error = await sendAgainst(status, { ...body, statusCode: status })

		expect(error.message).toBe(SEND_FAILED)
		expect(error.name).toBe(body.name)
		expect(error.statusCode).toBe(status)
	},
)

test('a response in no shape the provider documents says the send failed', async () => {
	const error = await sendAgainst(500, { error: 'boom' })

	expect(error.message).toBe(SEND_FAILED)
	expect(error.statusCode).toBe(500)
})

test('a 2xx without a message id says the send failed', async () => {
	const error = await sendAgainst(200, { ok: true })

	expect(error.message).toBe(SEND_FAILED)
	// The request was fine; the provider's answer wasn't.
	expect(error.statusCode).toBe(500)
})

test('a response in no documented shape takes its HTTP status', async () => {
	const error = await sendAgainst(503, { error: 'down' })

	expect(error.statusCode).toBe(503)
})

test('a provider error without a status keeps its name and takes the HTTP status', async () => {
	const error = await sendAgainst(429, {
		name: 'rate_limit_exceeded',
		message: 'Too many requests.',
		statusCode: null,
	})

	expect(error).toEqual({
		name: 'rate_limit_exceeded',
		message: SEND_FAILED,
		statusCode: 429,
	})
	expect(consoleError).toHaveBeenCalledWith(
		expect.stringContaining('Email send failed'),
		expect.objectContaining({
			name: 'rate_limit_exceeded',
			providerMessage: 'Too many requests.',
			httpStatus: 429,
		}),
	)
})

test('a refused address without a status still asks the user to check it', async () => {
	const error = await sendAgainst(422, { ...badTo, statusCode: null })

	expect(error.message).toBe(ADDRESS_REFUSED)
	expect(error.statusCode).toBe(422)
})

test.each([
	['a provider error', { name: 'application_error', message: 'Oops.' }],
	['a body in no documented shape', { error: 'boom' }],
])('%s logs the HTTP status it came with', async (_label, body) => {
	await sendAgainst(502, { ...body, statusCode: 500 })

	expect(consoleError).toHaveBeenCalledWith(
		expect.stringContaining('Email send failed'),
		expect.objectContaining({ httpStatus: 502 }),
	)
})

test('an unreadable body logs its HTTP status and only the parse error’s name', async () => {
	consoleError.mockImplementation(() => {})
	server.use(
		http.post(
			RESEND_URL,
			() =>
				new HttpResponse('<html>Blocked: sam@example.com</html>', {
					status: 429,
				}),
		),
	)

	await sendEmail(message)

	expect(consoleError).toHaveBeenCalledWith(
		expect.stringContaining('Email send failed'),
		expect.objectContaining({ httpStatus: 429, cause: 'SyntaxError' }),
	)
	expect(JSON.stringify(consoleError.mock.calls)).not.toContain('sam@')
})

test.each([
	[
		'its message',
		{ message: 'Mail to sam@example.com was refused.', code: 7 },
		{ providerMessage: 'Mail to [email] was refused.' },
	],
	[
		'its name',
		{ name: 'refused: sam@example.com', detail: { code: 7 } },
		{ providerName: 'refused: [email]' },
	],
])(
	'a body in no documented shape logs %s, redacted',
	async (_label, body, logged) => {
		await sendAgainst(500, body)

		expect(consoleError).toHaveBeenCalledWith(
			expect.stringContaining('Email send failed'),
			expect.objectContaining({
				...logged,
				body: { type: 'object', keys: Object.keys(body) },
			}),
		)
		expect(JSON.stringify(consoleError.mock.calls)).not.toContain('sam@')
	},
)

test('a version number and a sentence’s last period are not taken for an address', async () => {
	await sendAgainst(400, {
		name: 'validation_error',
		message: 'Upgrade to resend@4.0.0 or write to help@example.com.',
		statusCode: 400,
	})

	expect(consoleError).toHaveBeenCalledWith(
		expect.stringContaining('Email send failed'),
		expect.objectContaining({
			providerMessage: 'Upgrade to resend@4.0.0 or write to [email].',
		}),
	)
})

test('a response in no documented shape logs its shape, never its values', async () => {
	await sendAgainst(500, {
		error: 'boom',
		detail: 'sam@example.com',
		apiKey: 're_live_8f2c1d9e7b6a5f4e3d2c1b0a',
	})

	const logged = JSON.stringify(consoleError.mock.calls)
	expect(consoleError).toHaveBeenCalledWith(
		expect.stringContaining('Email send failed'),
		expect.objectContaining({
			body: { type: 'object', keys: ['error', 'detail', 'apiKey'] },
		}),
	)
	expect(logged).not.toContain('boom')
	expect(logged).not.toContain('sam@')
	expect(logged).not.toContain('re_live_')
})

test('a bare string in no documented shape is logged as a string, not its text', async () => {
	await sendAgainst(500, 're_live_8f2c1d9e7b6a5f4e3d2c1b0a sam@example.com')

	const logged = JSON.stringify(consoleError.mock.calls)
	expect(logged).not.toContain('re_live_')
	expect(logged).not.toContain('sam@')
	expect(consoleError).toHaveBeenCalledWith(
		expect.stringContaining('Email send failed'),
		expect.objectContaining({ body: { type: 'string' } }),
	)
})

test('an email address used as a key in an unknown body is redacted', async () => {
	await sendAgainst(500, { 'sam@example.com': 'refused' })

	const logged = JSON.stringify(consoleError.mock.calls)
	expect(logged).not.toContain('sam@')
	expect(logged).not.toContain('refused')
})

test('timeouts and network failures keep their own wording', async () => {
	consoleError.mockImplementation(() => {})
	server.use(http.post(RESEND_URL, () => HttpResponse.error()))
	const network = await sendEmail(message)
	if (network.status !== 'error') throw new Error('expected an error result')
	expect(network.error.message).toBe(
		'We couldn’t reach the email service. Try again.',
	)

	vi.stubEnv('RESEND_TIMEOUT_MS', '50')
	server.use(
		http.post(RESEND_URL, async () => {
			await delay(5000)
			return HttpResponse.json({ id: 'never-arrives' })
		}),
	)
	const timedOut = await sendEmail(message)
	if (timedOut.status !== 'error') throw new Error('expected an error result')
	expect(timedOut.error.message).toBe(
		'Sending the email took too long. Try again.',
	)
})

test('a failed send logs the recipient domain, not the address', async () => {
	consoleError.mockImplementation(() => {})
	server.use(http.post(RESEND_URL, () => HttpResponse.error()))

	await sendEmail(message)

	const logged = JSON.stringify(consoleError.mock.calls)
	expect(logged).not.toContain('sam@')
	expect(logged).toContain('example.com')
})

// Demo users have addresses under `.invalid` (demo.server.ts), a domain no
// mail can reach. A send to one, from any flow, must never reach the provider
// or be reported as a delivery failure, and must come back as an error result
// the caller already handles rather than a throw.
test('a send to an .invalid address never reaches the provider', async () => {
	let requests = 0
	server.use(
		http.post(RESEND_URL, () => {
			requests++
			return HttpResponse.json({ id: 'sent' })
		}),
	)

	const result = await sendEmail({ ...message, to: 'guest@demo.invalid' })

	expect(result.status).toBe('error')
	if (result.status !== 'error') throw new Error('expected an error result')
	expect(result.error.message).toBe('This address can’t receive email.')
	expect(requests).toBe(0)
	expect(consoleError).not.toHaveBeenCalled()
})
