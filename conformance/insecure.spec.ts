// Lane 2: a missing capability is a value, not a throw. The harness is loaded from
// http://insecure.test, which is not a potentially trustworthy origin (127.x and
// localhost are), so the page is not a secure context and has no navigator.locks.
// Each engine is launched with an HTTP proxy on 127.0.0.1 that forwards every request
// to the lane 2 vite server; no name is resolved outside this machine.
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { chromium, expect, firefox, test, webkit } from '@playwright/test'
import { PORT } from './vite.config'

const engines = { chromium, firefox, webkit }

function forwardProxy(): Promise<http.Server> {
	const server = http.createServer((request, response) => {
		const target = new URL(request.url ?? '/', 'http://insecure.test')
		const upstream = http.request(
			{
				host: '127.0.0.1',
				port: PORT,
				method: request.method,
				path: `${target.pathname}${target.search}`,
				headers: { ...request.headers, host: `127.0.0.1:${PORT}` },
			},
			(reply) => {
				response.writeHead(reply.statusCode ?? 502, reply.headers)
				reply.pipe(response)
			},
		)
		upstream.on('error', () => response.destroy())
		request.pipe(upstream)
	})
	return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)))
}

test('G6, G7: on an insecure origin createTabula does not throw and every result reports the missing capability', async ({
	browserName,
}) => {
	const proxy = await forwardProxy()
	const { port } = proxy.address() as AddressInfo
	const browser = await engines[browserName].launch({
		headless: true,
		proxy: { server: `http://127.0.0.1:${port}` },
	})
	try {
		const page = await browser.newPage()
		const errors: string[] = []
		page.on('pageerror', (error) => errors.push(String(error)))
		await page.goto('http://insecure.test/')
		await page.waitForFunction(() => (window as any).__ready === true)

		// Precondition: this really is an insecure page without Web Locks.
		expect(
			await page.evaluate(() => ({
				host: location.hostname,
				secure: isSecureContext,
				locks: 'locks' in navigator,
			})),
		).toEqual({ host: 'insecure.test', secure: false, locks: false })

		const result = await page.evaluate(async () => {
			const agent = (window as any).__agent
			const created = agent.create('insecure')
			if (!created.ok) return { created }
			const capabilities = await agent.ready('insecure')
			agent.leaderRun('insecure')
			const claim = await agent.claim('insecure', 'editor')
			await new Promise((resolve) => setTimeout(resolve, 100))
			return {
				created: { ok: created.ok },
				capabilities,
				claim,
				leaderLog: agent.leaderLog('insecure'),
				leaderEnd: agent.leaderEnd('insecure'),
				leaderOwner: agent.leaderOwner('insecure'),
				roleOwner: agent.roleOwner('insecure', 'editor'),
				members: agent.members('insecure'),
				send: agent.send('insecure', 'ping', { n: 1 }),
				destroyed: await agent.destroy('insecure'),
			}
		})
		expect(result).toEqual({
			created: { ok: true },
			capabilities: { locks: 'unsupported', query: 'unsupported', channel: 'supported' },
			claim: { status: 'unsupported' },
			leaderLog: [],
			leaderEnd: { reason: 'unsupported' },
			leaderOwner: { kind: 'unknown' },
			roleOwner: { kind: 'unknown' },
			members: null,
			send: 'sent',
			destroyed: { ok: true },
		})
		expect(errors).toEqual([])
	} finally {
		await browser.close()
		await new Promise((resolve) => proxy.close(resolve))
	}
})
