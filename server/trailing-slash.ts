import { type RequestHandler } from 'express'

/**
 * Strips trailing slashes from GET requests (except `/`) and collapses
 * repeated slashes and backslashes so the redirect target can never become a
 * protocol-relative URL like `//evil.com` or `/\evil.com`.
 *
 * https://github.com/epicweb-dev/epic-stack/discussions/108
 */
export function trailingSlashRedirect(): RequestHandler {
	return (req, res, next) => {
		if (req.method === 'GET' && req.path.endsWith('/') && req.path.length > 1) {
			const query = req.url.slice(req.path.length)
			const collapsed = req.path.replace(/[\\/]+/g, '/')
			const trimmed = collapsed.replace(/^\/+/, '').replace(/\/+$/, '')
			const safepath = trimmed ? `/${trimmed}` : '/'
			res.redirect(302, safepath + query)
		} else {
			next()
		}
	}
}
