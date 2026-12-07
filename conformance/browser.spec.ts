import { type BrowserContext, test } from '@playwright/test'
import type { AgentApi } from './harness/agent'
import { type Driver, type Tab, scenarios } from './scenarios'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Drives scenarios over real pages: tabs are pages of one context (shared origin). */
function browserDriver(context: BrowserContext, engine: string, baseURL: string): Driver {
	return {
		engine,
		baseUrl: baseURL,
		async open(options) {
			const page = await context.newPage()
			const errors: string[] = []
			page.on('pageerror', (error) => errors.push(String(error)))
			if (options?.locks === false)
				await page.addInitScript(() => {
					Object.defineProperty(Navigator.prototype, 'locks', {
						value: undefined,
						configurable: true,
					})
				})
			if (options?.query === false)
				await page.addInitScript(() => {
					Object.defineProperty(LockManager.prototype, 'query', {
						value() {
							throw new Error('query is unavailable')
						},
						configurable: true,
					})
				})
			await page.goto(baseURL)
			await page.waitForFunction(() => (window as any).__ready === true)
			const agent = new Proxy({} as Record<string, unknown>, {
				get:
					(_, op: string) =>
					(...args: unknown[]) =>
						page.evaluate(
							([name, params]) => (window as any).__agent[name as string](...(params as unknown[])),
							[op, args] as const,
						),
			}) as Tab['agent']
			return {
				agent: agent as Tab['agent'] & AgentApi,
				locks: () =>
					page.evaluate(async () => {
						const table = await navigator.locks.query()
						const plain = (l: LockInfo) => ({
							name: l.name ?? '',
							mode: l.mode ?? '',
							clientId: l.clientId ?? '',
						})
						return {
							held: (table.held ?? []).map(plain),
							pending: (table.pending ?? []).map(plain),
						}
					}),
				close: () => page.close(),
			}
		},
		async until(what, cond) {
			const start = Date.now()
			while (Date.now() - start < 8000) {
				if (await cond()) return
				await sleep(25)
			}
			throw new Error(`timed out waiting for ${what}`)
		},
	}
}

test.describe.configure({ mode: 'serial' })

for (const scenario of scenarios)
	test(`${scenario.guarantees.join(',')}: ${scenario.name}`, async ({
		context,
		browserName,
		baseURL,
	}) => {
		if (scenario.knownIssue) test.fail(true, scenario.knownIssue)
		await scenario.run(browserDriver(context, browserName, baseURL as string))
	})
