import { expect, test, vi } from 'vitest'
import { loader as robotsLoader } from './robots[.]txt.ts'
import { loader as sitemapLoader } from './sitemap[.]xml.ts'

const APP_ORIGIN = 'https://useqm.example'

function stubEnv(vars: Record<string, string>) {
	for (const [name, value] of Object.entries(vars)) vi.stubEnv(name, value)
	return { [Symbol.dispose]: () => vi.unstubAllEnvs() }
}

test('robots.txt serves plain text with expected disallow rules, no /_auth, and APP_ORIGIN sitemap', async () => {
	using _env = stubEnv({ NODE_ENV: 'production', APP_ORIGIN })
	const response = robotsLoader()
	expect(response.headers.get('Content-Type')).toBe('text/plain; charset=utf-8')
	const body = await response.text()
	expect(body).toContain('User-agent: *')
	for (const path of [
		'/settings',
		'/resources',
		'/admin',
		'/household',
		'/recipes',
		'/staples',
		'/inventory',
		'/plan',
		'/shopping',
	]) {
		expect(body).toContain(`Disallow: ${path}`)
	}
	expect(body).not.toContain('/_auth')
	expect(body).toContain(`Sitemap: ${APP_ORIGIN}/sitemap.xml`)
})

test('sitemap.xml serves cacheable XML listing the 5 public routes with APP_ORIGIN', async () => {
	using _env = stubEnv({ NODE_ENV: 'production', APP_ORIGIN })
	const response = sitemapLoader()
	expect(response.headers.get('Content-Type')).toBe(
		'application/xml; charset=utf-8',
	)
	expect(response.headers.get('Cache-Control')).toBe('public, max-age=300')
	const body = await response.text()
	expect(body).toMatch(/^<\?xml version="1\.0" encoding="UTF-8"\?>/)
	expect(body).toContain(
		'<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
	)

	const expected = [
		[`${APP_ORIGIN}/`, '1.0'],
		[`${APP_ORIGIN}/about`, '0.3'],
		[`${APP_ORIGIN}/support`, '0.3'],
		[`${APP_ORIGIN}/privacy`, '0.2'],
		[`${APP_ORIGIN}/tos`, '0.2'],
	] as const
	const matches = [
		...body.matchAll(
			/<url>\s*<loc>([^<]+)<\/loc>\s*<priority>([^<]+)<\/priority>\s*<\/url>/g,
		),
	]
	expect(matches.map((match) => [match[1], match[2]])).toEqual(expected)
})
