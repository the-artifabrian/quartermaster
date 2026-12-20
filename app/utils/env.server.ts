import { z } from 'zod'

// Optional vars are conventionally present-but-empty in .env files, so treat
// '' the same as unset before validating.
const emptyAsUndefined = (value: unknown) => (value === '' ? undefined : value)

// An exact http(s) origin: no path, query or trailing slash, which would turn
// `${origin}/verify` into a different URL.
function isBareOrigin(value: string) {
	if (!URL.canParse(value)) return false
	const url = new URL(value)
	return (
		(url.protocol === 'https:' || url.protocol === 'http:') &&
		url.origin === value
	)
}

const nonEmptyString = z
	.string()
	.refine((value) => value.trim().length > 0, 'must not be empty')

const schema = z.object({
	NODE_ENV: z.enum(['production', 'development', 'test'] as const),
	DATABASE_PATH: nonEmptyString,
	DATABASE_URL: nonEmptyString,
	DATA_VOLUME_PATH: z.string().optional(),
	SESSION_SECRET: nonEmptyString.refine(
		(value) => value.split(',').every((segment) => segment.trim().length > 0),
		'every secret segment must be non-empty',
	),
	// The origin for every absolute URL the app hands out. What uses it is
	// listed in docs/ARCHITECTURE.md under "Deployment and recovery". Required
	// in production (the refinement below); elsewhere it defaults to
	// http://localhost:$PORT (app/utils/app-origin.server.ts).
	APP_ORIGIN: z.preprocess(
		emptyAsUndefined,
		z
			.string()
			.refine(
				isBareOrigin,
				'must be a bare origin such as https://useqm.app (http or https, no path or trailing slash)',
			)
			.optional(),
	),
	// The value our Cloudflare Transform Rule puts in x-qm-edge. Optional:
	// without it rate limits key on fly-client-ip (docs/ARCHITECTURE.md,
	// "Deployment and recovery").
	CF_EDGE_SECRET: z.preprocess(emptyAsUndefined, z.string().optional()),
	// Everything that reads this compares === 'true' (index.ts,
	// resources/images.tsx, the production guard below). Validating it here
	// keeps a typo like MOCKS=fasle from silently meaning anything at all.
	MOCKS: z.preprocess(emptyAsUndefined, z.enum(['true', 'false']).optional()),
	POSTHOG_API_KEY: z.string().optional(),
	POSTHOG_HOST: z.url().optional(),
	// Git commit injected by the existing container build. Safe to expose as a
	// low-cardinality release identifier for client performance telemetry.
	COMMIT_SHA: z.string().optional(),
	// Optional outside production; the refinement below requires it in
	// production, where a missing key means silently undelivered mail rather
	// than an error.
	RESEND_API_KEY: z.string().optional(),
	// Override for the email provider request timeout, in whole ms (default
	// 10000). A malformed value must fail the boot here. At send time it would
	// become Number('10s') === NaN or Number('') === 0, and a 0ms timeout
	// aborts every email before the request leaves the process.
	RESEND_TIMEOUT_MS: z.preprocess(
		emptyAsUndefined,
		z
			.string()
			.regex(/^[1-9]\d*$/, 'must be a positive whole number of milliseconds')
			.optional(),
	),
	ALLOW_INDEXING: z.enum(['true', 'false']).optional(),

	// iOS shell (optional). Without a Team ID the apple-app-site-association
	// file is a 404; IOS_BUNDLE_ID defaults to app.useqm.ios.
	APPLE_TEAM_ID: z.preprocess(emptyAsUndefined, z.string().optional()),
	IOS_BUNDLE_ID: z.preprocess(emptyAsUndefined, z.string().optional()),

	// Anthropic API (optional, for AI Recipe import and enhancement)
	ANTHROPIC_API_KEY: z.string().optional(),

	// Groq API (optional, for Whisper speech-to-text)
	GROQ_API_KEY: z.string().optional(),

	// Stripe (all optional; subscription features only run when configured)
	STRIPE_SECRET_KEY: z.string().optional(),
	STRIPE_WEBHOOK_SECRET: z.string().optional(),
	STRIPE_PRO_YEARLY_PRICE_ID: z.string().optional(),

	// Tigris Object Storage Configuration
	AWS_ACCESS_KEY_ID: nonEmptyString,
	AWS_SECRET_ACCESS_KEY: nonEmptyString,
	AWS_REGION: nonEmptyString,
	AWS_ENDPOINT_URL_S3: z.url(),
	BUCKET_NAME: nonEmptyString,
})

// Outside production a missing RESEND_API_KEY only makes sendEmail log the
// message instead of sending it, which is useful in dev. In production that
// silence is the failure: signup verification, password reset and email-change
// mail all stop arriving while every request still succeeds and the
// healthcheck stays green, so users lock themselves out and nothing reports
// it. A dropped or rotated secret should fail validation instead, written
// on the schema so it reports through the same aggregated error path as every
// other field, alongside anything else that's missing.
const validatedSchema = schema.superRefine((env, ctx) => {
	if (
		env.NODE_ENV === 'production' &&
		env.MOCKS !== 'true' &&
		!env.RESEND_API_KEY
	) {
		ctx.addIssue({
			code: 'custom',
			path: ['RESEND_API_KEY'],
			message:
				'required in production — without it every verification, password-reset and email-change email is dropped silently',
		})
	}
	// No MOCKS exemption: production must never fall back to a default origin,
	// and the Playwright server (production mode with mocks) sets its own.
	if (env.NODE_ENV === 'production' && !env.APP_ORIGIN) {
		ctx.addIssue({
			code: 'custom',
			path: ['APP_ORIGIN'],
			message:
				'required in production. Set it to the site origin, such as https://useqm.app',
		})
	}
	if (
		env.NODE_ENV === 'production' &&
		env.MOCKS !== 'true' &&
		env.SESSION_SECRET.split(',').some(
			(segment) => segment.trim() === 'local-development-only',
		)
	) {
		ctx.addIssue({
			code: 'custom',
			path: ['SESSION_SECRET'],
			message:
				'must not use the local-development-only placeholder in production',
		})
	}
})

declare global {
	namespace NodeJS {
		interface ProcessEnv extends z.infer<typeof schema> {}
	}
}

export function parseEnv(env: Record<string, string | undefined>) {
	return validatedSchema.safeParse(env)
}

export function init() {
	const parsed = parseEnv(process.env)

	if (parsed.success === false) {
		console.error(
			'❌ Invalid environment variables:',
			z.flattenError(parsed.error).fieldErrors,
		)

		throw new Error('Invalid environment variables')
	}
}

/**
 * The environment variables the browser sees, as `window.ENV` (root.tsx) and
 * `global.ENV` on the server (entry.server.tsx). Everything returned here is
 * sent to the client, so add nothing secret.
 */
export function getEnv() {
	const commitSha = process.env.COMMIT_SHA?.trim()
	return {
		MODE: process.env.NODE_ENV,
		POSTHOG_API_KEY: process.env.POSTHOG_API_KEY,
		POSTHOG_HOST: process.env.POSTHOG_HOST,
		APP_BUILD: commitSha ? commitSha.slice(0, 12) : 'unknown',
		ALLOW_INDEXING: process.env.ALLOW_INDEXING,
	}
}

type ENV = ReturnType<typeof getEnv>

declare global {
	var ENV: ENV
	interface Window {
		ENV: ENV
	}
}
