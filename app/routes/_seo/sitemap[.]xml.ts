import { getAppOrigin } from '#app/utils/app-origin.server.ts'

const PUBLIC_ROUTES = [
	{ path: '/', priority: '1.0' },
	{ path: '/about', priority: '0.3' },
	{ path: '/support', priority: '0.3' },
	{ path: '/privacy', priority: '0.2' },
	{ path: '/tos', priority: '0.2' },
] as const

function escapeXml(value: string): string {
	return value
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&apos;')
}

export function loader() {
	const origin = getAppOrigin()
	const urls = PUBLIC_ROUTES.map(
		({ path, priority }) =>
			`  <url>\n    <loc>${escapeXml(`${origin}${path}`)}</loc>\n    <priority>${priority}</priority>\n  </url>`,
	).join('\n')
	const body = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`
	return new Response(body, {
		headers: {
			'Content-Type': 'application/xml; charset=utf-8',
			'Cache-Control': 'public, max-age=300',
		},
	})
}
