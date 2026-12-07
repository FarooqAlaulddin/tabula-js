// A fake event stream for the T5f scenario: one global log of ids 1..N, replay after a cursor,
// then live frames. Served by the lane 3 static server (127.0.0.1 only).

export function createSse() {
	let latest = 0
	let timer = null
	const log = []
	const conns = []
	const live = new Set()

	const frame = (id) => `id: ${id}\ndata: ${id}\n\n`

	function tick() {
		latest += 1
		log.push({ id: latest, t: Date.now() })
		for (const conn of live) conn.res.write(frame(latest))
	}

	return {
		reset() {
			if (timer) clearInterval(timer)
			timer = null
			latest = 0
			log.length = 0
			conns.length = 0
		},
		stop() {
			if (timer) clearInterval(timer)
			timer = null
			for (const conn of live) conn.res.end()
			live.clear()
		},
		/** Returns true when the request was an SSE route. */
		handle(req, res, url) {
			if (url.pathname === '/sse') {
				const header = Number(req.headers['last-event-id'])
				const after =
					Number.isFinite(header) && header > 0
						? header
						: Number(url.searchParams.get('after') ?? 0)
				res.writeHead(200, {
					'content-type': 'text/event-stream',
					'cache-control': 'no-store',
				})
				const conn = {
					res,
					label: url.searchParams.get('c') ?? '',
					after,
					openedAt: Date.now(),
					closedAt: null,
					sent: 0,
				}
				conns.push(conn)
				for (const e of log) if (e.id > after) res.write(frame(e.id))
				live.add(conn)
				res.write(': open\n\n')
				req.on('close', () => {
					live.delete(conn)
					conn.closedAt = Date.now()
				})
				return true
			}
			if (url.pathname === '/sse-ctl') {
				const cmd = url.searchParams.get('cmd')
				if (cmd === 'start') {
					const ms = Number(url.searchParams.get('ms') ?? 100)
					const n = Number(url.searchParams.get('n') ?? 100)
					const end = latest + n
					if (timer) clearInterval(timer)
					timer = setInterval(() => {
						tick()
						if (latest >= end) {
							clearInterval(timer)
							timer = null
						}
					}, ms)
				} else if (cmd === 'reset') this.reset()
				res.setHeader('content-type', 'application/json')
				res.end(JSON.stringify({ latest }))
				return true
			}
			if (url.pathname === '/sse-stats') {
				res.setHeader('content-type', 'application/json')
				res.end(
					JSON.stringify({
						latest,
						running: timer !== null,
						conns: conns.map(({ res: _r, ...c }) => c),
					}),
				)
				return true
			}
			return false
		},
	}
}
