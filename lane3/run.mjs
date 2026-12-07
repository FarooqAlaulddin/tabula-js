// usage: node lane3/run.mjs barrier | suite [id-filter...] | all
// Starts a static server (127.0.0.1, free port in 54200-54299) and a headless Chrome,
// runs the lane 3 matrix, and always cleans up what it started.
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { runBarrier } from './barrier.mjs'
import { Chrome } from './lib.mjs'
import { createSse } from './sse.mjs'
import { runSuite } from './suite.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const which = process.argv[2] ?? 'barrier'
const sse = createSse()

async function startServer() {
	const bundle = await build({
		entryPoints: [join(here, 'harness/entry.ts')],
		bundle: true,
		write: false,
		format: 'iife',
		target: 'es2022',
		sourcemap: false,
	})
	const js = bundle.outputFiles[0].text
	const html = readFileSync(join(here, 'harness/harness.html'), 'utf8')
	const server = createServer((req, res) => {
		const url = new URL(req.url, 'http://127.0.0.1')
		if (sse.handle(req, res, url)) return
		if (url.pathname === '/harness.js') {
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
	for (let port = 54200; port <= 54299; port++) {
		if (port === 54258) continue
		try {
			await new Promise((resolve, reject) => {
				server.once('error', reject)
				server.listen(port, '127.0.0.1', () => {
					server.off('error', reject)
					resolve()
				})
			})
			return { server, port }
		} catch (error) {
			if (error.code !== 'EADDRINUSE') throw error
		}
	}
	throw new Error('no free port in 54200-54299')
}

let server = null
let chrome = null
// macOS: once the display turns off, a running headless Chrome reports every tab as visible
// until it turns on again, so background tabs cannot be made hidden. The run keeps the display
// on: -u turns it on if it is off, -d holds off display sleep, -w ends with this process.
const awake =
	process.platform === 'darwin'
		? spawn('caffeinate', ['-d', '-u', '-w', String(process.pid)], { stdio: 'ignore' })
		: null
let cleaning = false
async function cleanup() {
	if (cleaning) return
	cleaning = true
	awake?.kill()
	try {
		await chrome?.close()
	} catch (error) {
		console.error('chrome cleanup failed', error)
	}
	await new Promise((resolve) => {
		if (!server) return resolve()
		sse.stop()
		server.closeAllConnections?.()
		server.close(() => resolve())
		setTimeout(resolve, 1500)
	})
}
for (const sig of ['SIGINT', 'SIGTERM']) {
	process.on(sig, async () => {
		await cleanup()
		process.exit(130)
	})
}

let code = 1
try {
	if (!['barrier', 'suite', 'all'].includes(which)) throw new Error(`unknown lane: ${which}`)
	const started = await startServer()
	server = started.server
	chrome = await new Chrome().launch()
	console.log(`chrome ${chrome.version} pid ${chrome.pid} server 127.0.0.1:${started.port}`)
	const base = `http://127.0.0.1:${started.port}`
	code = 0
	if (which === 'suite' || which === 'all') {
		const summary = await runSuite({ chrome, base })
		if (summary.failed > 0) code = 1
	}
	if (which === 'barrier' || which === 'all') {
		const summary = await runBarrier({ chrome, base })
		if (summary.failed > 0) code = 1
	}
} catch (error) {
	console.error('lane3 run failed:', error)
} finally {
	await cleanup()
}
process.exit(code)
