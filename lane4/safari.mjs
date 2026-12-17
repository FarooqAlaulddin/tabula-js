// Lane 4 driver: real Safari over safaridriver (W3C WebDriver), and a 127.0.0.1 server
// for the lane 3 harness page. Safari allows one automation session; every tab of a run
// lives in it. Running a script in a tab means switching to it, which brings that tab to
// the front: scenarios read hidden tabs only from their own logs, after the fact.
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const here = dirname(fileURLToPath(import.meta.url))
const harnessDir = join(here, '../lane3/harness')

async function listen(server, from, to) {
	for (let port = from; port <= to; port++) {
		try {
			await new Promise((resolve, reject) => {
				server.once('error', reject)
				server.listen(port, '127.0.0.1', () => {
					server.off('error', reject)
					resolve()
				})
			})
			return port
		} catch (error) {
			if (error.code !== 'EADDRINUSE') throw error
		}
	}
	throw new Error(`no free port in ${from}-${to}`)
}

/**
 * Serves the lane 3 harness on one origin, and a plain page on a second origin.
 * `routes` adds paths to the first origin: { '/path': { type, body } } (lane 5 pages).
 */
export async function startServers(routes = {}) {
	const bundle = await build({
		entryPoints: [join(harnessDir, 'entry.ts')],
		bundle: true,
		write: false,
		format: 'iife',
		target: 'es2022',
	})
	const js = bundle.outputFiles[0].text
	const html = readFileSync(join(harnessDir, 'harness.html'), 'utf8')
	const main = createServer((req, res) => {
		const url = new URL(req.url, 'http://127.0.0.1')
		const extra = routes[url.pathname]
		if (extra) {
			res.setHeader('content-type', extra.type)
			res.end(extra.body)
		} else if (url.pathname === '/harness.js') {
			res.setHeader('content-type', 'text/javascript')
			res.end(js)
		} else if (url.pathname === '/harness.html') {
			res.setHeader('content-type', 'text/html')
			res.end(html)
		} else if (url.pathname === '/away.html') {
			res.setHeader('content-type', 'text/html')
			res.end('<!doctype html><title>away</title>away')
		} else {
			res.statusCode = 404
			res.end('not found')
		}
	})
	const other = createServer((_req, res) => {
		res.setHeader('content-type', 'text/html')
		res.end('<!doctype html><title>other origin</title>other origin')
	})
	const port = await listen(main, 54400, 54449)
	const otherPort = await listen(other, 54450, 54499)
	return {
		base: `http://127.0.0.1:${port}`,
		otherBase: `http://127.0.0.1:${otherPort}`,
		close: () => Promise.all([main, other].map((s) => new Promise((r) => s.close(r)))),
	}
}

export class Safari {
	async launch() {
		this.port = 54390 + Math.floor(Math.random() * 9)
		this.proc = spawn('safaridriver', ['-p', String(this.port)], { stdio: 'ignore' })
		this.base = `http://127.0.0.1:${this.port}`
		let last
		for (let i = 0; i < 50; i++) {
			try {
				const res = await fetch(`${this.base}/session`, {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ capabilities: { alwaysMatch: { browserName: 'safari' } } }),
				})
				const body = await res.json()
				if (body.value?.sessionId) {
					this.session = body.value.sessionId
					this.caps = body.value.capabilities
					await this.cmd('POST', '/timeouts', { script: 30000, pageLoad: 30000 })
					return
				}
				last = JSON.stringify(body.value)
			} catch (error) {
				last = error.message
			}
			await sleep(200)
		}
		throw new Error(`safaridriver session failed: ${last}`)
	}

	async cmd(method, path, body) {
		const res = await fetch(`${this.base}/session/${this.session}${path}`, {
			method,
			headers: { 'content-type': 'application/json' },
			body: body === undefined ? undefined : JSON.stringify(body),
			// A stuck driver call fails the check instead of hanging the run.
			signal: AbortSignal.timeout(60000),
		}).catch((error) => {
			throw new Error(
				`${method} ${path}: ${error.name === 'TimeoutError' ? 'no driver response in 60 s' : error.message}`,
			)
		})
		const data = await res.json()
		if (data.value?.error)
			throw new Error(`${method} ${path}: ${data.value.error}: ${data.value.message}`)
		return data.value
	}

	current = null

	async use(handle) {
		if (this.current === handle) return
		await this.cmd('POST', '/window', { handle })
		this.current = handle
	}

	/** Runs `expr` (an expression, may be a promise) in the tab and returns its JSON value. */
	async ev(handle, expr) {
		await this.use(handle)
		const out = await this.cmd('POST', '/execute/async', {
			script: `const done = arguments[arguments.length - 1];
				try { Promise.resolve((0, eval)(arguments[0])).then(
					(v) => done({ ok: v === undefined ? null : JSON.parse(JSON.stringify(v)) }),
					(e) => done({ err: String(e) })) } catch (e) { done({ err: String(e) }) }`,
			args: [expr],
		})
		if (out && 'err' in out) throw new Error(`in page: ${out.err} (${expr.slice(0, 80)})`)
		return out?.ok ?? null
	}

	/** Opens a new tab at `url`; returns its handle. The new tab is in front afterwards. */
	async newTab(url) {
		const { handle } = await this.cmd('POST', '/window/new', { type: 'tab' })
		await this.use(handle)
		await this.cmd('POST', '/url', { url })
		return handle
	}

	async handles() {
		return this.cmd('GET', '/window/handles')
	}

	async navigate(handle, url) {
		await this.use(handle)
		await this.cmd('POST', '/url', { url })
	}

	async back(handle) {
		await this.use(handle)
		await this.cmd('POST', '/back', {})
	}

	async closeTab(handle) {
		await this.use(handle)
		const left = await this.cmd('DELETE', '/window')
		this.current = null
		// The closed tab was the current browsing context: move to one that still exists.
		if (left?.length) await this.use(left[0])
	}

	/** Moves and sizes the tab's window. (Do not minimize: Safari's driver stops answering.) */
	async place(handle, rect) {
		await this.use(handle)
		await this.cmd('POST', '/window/rect', rect)
	}

	/** Switching to a tab in another window and back gives the target's window focus. */
	async focusWindow(handle, via) {
		this.current = null
		await this.use(via)
		await this.use(handle)
	}

	/** A WebDriver element click: Safari dispatches it as a user click. */
	async click(handle, selector) {
		await this.use(handle)
		const el = await this.cmd('POST', '/element', { using: 'css selector', value: selector })
		const id = Object.values(el)[0]
		await this.cmd('POST', `/element/${id}/click`, {})
	}

	async quit() {
		try {
			if (this.session) await this.cmd('DELETE', '')
		} catch {}
		this.proc?.kill()
	}
}
