import { getAppOrigin } from '#app/utils/app-origin.server.ts'

const DISALLOWED_PATHS = [
	'/settings',
	'/resources',
	'/admin',
	'/household',
	'/recipes',
	'/staples',
	'/inventory',
	'/plan',
	'/shopping',
]

export function loader() {
	const lines = [
		'User-agent: *',
		...DISALLOWED_PATHS.map((path) => `Disallow: ${path}`),
		'',
		`Sitemap: ${getAppOrigin()}/sitemap.xml`,
		'',
	]
	return new Response(lines.join('\n'), {
		headers: {
			'Content-Type': 'text/plain; charset=utf-8',
		},
	})
}
