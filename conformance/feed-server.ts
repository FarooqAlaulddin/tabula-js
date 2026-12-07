// A same-origin test server for the recipe pages, mounted into the lane 2 vite server
// (127.0.0.1 only). /feed/events is a server-sent event stream that resumes after the
// cursor it is given; the control endpoints let the spec count open streams, push
// events, and set the deployed version and session validity.
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Plugin } from 'vite'

interface Stream {
	cursor: string
	response: ServerResponse
}

export function feedServer(): Plugin {
	let streams = new Set<Stream>()
	let connects: string[] = []
	let events: number[] = []
	let version = 'v1'
	let session = 'valid'

	const send = (stream: Stream, id: number) => stream.response.write(`id: ${id}\ndata: e${id}\n\n`)

	return {
		name: 'tabula-feed-server',
		configureServer(server) {
			server.middlewares.use((request: IncomingMessage, response: ServerResponse, next) => {
				const url = new URL(request.url ?? '/', 'http://127.0.0.1')
				const reply = (body: unknown) => {
					response.setHeader('content-type', 'application/json')
					response.end(JSON.stringify(body))
				}
				switch (url.pathname) {
					case '/feed/events': {
						const cursor = url.searchParams.get('cursor') ?? ''
						response.writeHead(200, {
							'content-type': 'text/event-stream',
							'cache-control': 'no-store',
							connection: 'keep-alive',
						})
						response.write(': open\n\n')
						const stream = { cursor, response }
						streams.add(stream)
						connects.push(cursor)
						// Resume: everything after the cursor (an empty cursor re-anchors at the end).
						if (cursor !== '') for (const id of events) if (id > Number(cursor)) send(stream, id)
						request.on('close', () => streams.delete(stream))
						return
					}
					case '/feed/emit': {
						const id = events.length + 1
						events.push(id)
						for (const stream of streams) send(stream, id)
						return reply({ id, delivered: streams.size })
					}
					case '/feed/state':
						return reply({ open: streams.size, connects, events: events.length })
					case '/feed/reset':
						for (const stream of streams) stream.response.end()
						streams = new Set()
						connects = []
						events = []
						version = 'v1'
						session = 'valid'
						return reply({ ok: true })
					case '/feed/version':
						if (url.searchParams.has('set')) version = url.searchParams.get('set') ?? version
						response.setHeader('content-type', 'text/plain')
						return response.end(version)
					case '/feed/session':
						if (url.searchParams.has('set')) session = url.searchParams.get('set') ?? session
						response.setHeader('content-type', 'text/plain')
						return response.end(session)
					default:
						return next()
				}
			})
		},
	}
}
