import { createRequestHandler } from '@react-router/express'
import express from 'express'
import { runWithDisconnectSignal } from '#app/utils/event-streams.server.ts'

export const app = express()

// server/index.ts mounts this app, and a mounted Express app sets its own
// X-Powered-By, so turning it off on the outer app alone leaves it on.
app.disable('x-powered-by')

// Given a function, React Router re-derives the route tree (one regex per
// route, over a hundred routes) on every request, which the development
// server needs for a fresh build on each change. Production resolves the build
// once and hands over the object.
const loadBuild = () => import('virtual:react-router/server-build')

// Bun's node:http ServerResponse does not emit 'close' when a client
// drops an open SSE connection, so @react-router/express's request.signal
// never aborts. req 'aborted' and req.socket 'close' fire immediately, so
// bridge them (plus res 'close' for Node) into an AbortSignal via
// AsyncLocalStorage. Detach listeners on res 'finish' so keep-alive
// sockets never accumulate listeners.
app.use('/resources/household-events', (req, res, next) => {
	const controller = new AbortController()
	if (req.aborted || req.socket?.destroyed || res.destroyed) {
		controller.abort()
		return runWithDisconnectSignal(controller.signal, () => next())
	}
	const socket = req.socket
	const cleanupListeners = () => {
		req.off('aborted', onDisconnect)
		res.off('close', onDisconnect)
		res.off('finish', onFinish)
		socket?.off('close', onDisconnect)
	}
	const onDisconnect = () => {
		cleanupListeners()
		controller.abort()
	}
	const onFinish = () => {
		cleanupListeners()
	}
	req.once('aborted', onDisconnect)
	res.once('close', onDisconnect)
	res.once('finish', onFinish)
	socket?.once('close', onDisconnect)
	return runWithDisconnectSignal(controller.signal, () => next())
})

app.use(
	createRequestHandler({
		mode: process.env.NODE_ENV ?? 'development',
		build:
			process.env.NODE_ENV === 'production' ? await loadBuild() : loadBuild,
	}),
)
