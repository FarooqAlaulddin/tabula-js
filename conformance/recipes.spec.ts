// Lane 2 for recipes 1, 3 and 4: the recipe source in real Chromium, Firefox and WebKit
// (headless), with a real server-sent event stream from the same loopback origin.
// Pages of one context share locks, channels and the server.
import { type Page, expect, test } from '@playwright/test'

type Recipes = Record<string, (...args: unknown[]) => unknown>

async function open(page: Page) {
	await page.goto('/recipes.html')
	await page.waitForFunction(() => (window as any).__ready === true)
	return (name: string, ...args: unknown[]) =>
		page.evaluate(
			([op, params]) =>
				((window as any).__recipes as Recipes)[op as string](...(params as unknown[])),
			[name, args] as const,
		)
}

async function server(page: Page, path: string) {
	const response = await page.request.get(path)
	return response.headers()['content-type']?.includes('json') ? response.json() : response.text()
}

async function until(what: string, cond: () => Promise<boolean>) {
	const start = Date.now()
	while (Date.now() - start < 10_000) {
		if (await cond()) return
		await new Promise((resolve) => setTimeout(resolve, 50))
	}
	throw new Error(`timed out waiting for ${what}`)
}

test.describe.configure({ mode: 'serial' })

test.beforeEach(async ({ page }) => {
	await page.goto('/recipes.html')
	await server(page, '/feed/reset')
})

test('recipe 1: three tabs hold one server stream; every tab applies each event once; closing the leader hands over with the cursor (T4, T5)', async ({
	context,
	page,
}) => {
	const pages = [page, await context.newPage(), await context.newPage()]
	const calls = []
	for (const p of pages) calls.push(await open(p))
	for (const call of calls) {
		const caps = (await call('capabilities')) as Record<string, string> | null
		expect(caps).toEqual({ locks: 'supported', query: 'supported', channel: 'supported' })
	}
	for (const call of calls) expect(await call('startFeed')).toBe('shared')
	await until('one open stream', async () => (await server(page, '/feed/state')).open === 1)
	const leaders = []
	for (const call of calls) leaders.push(await call('isLeader'))
	expect(leaders.filter(Boolean)).toHaveLength(1)

	for (let i = 0; i < 3; i++) await server(page, '/feed/emit')
	for (const call of calls)
		await until('events 1-3 applied', async () => (await call('applied')).length === 3)
	for (const call of calls) expect(await call('applied')).toEqual([1, 2, 3])

	const leaderIndex = leaders.indexOf(true)
	await pages[leaderIndex]?.close()
	const rest = calls.filter((_, i) => i !== leaderIndex)
	await until('a new leader', async () => {
		const flags = await Promise.all(rest.map((call) => call('isLeader')))
		return flags.filter(Boolean).length === 1
	})
	await until('exactly one stream after handover', async () => {
		const state = await server(page, '/feed/state')
		return state.open === 1 && state.connects.length === 2
	})
	expect((await server(page, '/feed/state')).connects).toEqual(['', '3'])
	await server(page, '/feed/emit')
	for (const call of rest)
		await until('event 4 applied', async () => (await call('applied')).length === 4)
	for (const call of rest) expect(await call('applied')).toEqual([1, 2, 3, 4])
})

test('recipe 1: yielding hands the stream to a tab that joined after the last event; it takes the cursor from a peer (T5)', async ({
	context,
	page,
}) => {
	const a = await open(page)
	expect(await a('startFeed')).toBe('shared')
	await until('A streams', async () => (await server(page, '/feed/state')).open === 1)
	expect(await a('isLeader')).toBe(true)
	for (let i = 0; i < 2; i++) await server(page, '/feed/emit')
	await until('A applied 2', async () => (await a('applied')).length === 2)
	const late = await context.newPage()
	const b = await open(late)
	expect(await b('startFeed')).toBe('shared')
	expect(await b('applied')).toEqual([])
	expect(await b('isLeader')).toBe(false)
	await a('yieldLeadership')
	await until('B leads', async () => (await b('isLeader')) === true)
	await until('B streams', async () => {
		const state = await server(page, '/feed/state')
		return state.open === 1 && state.connects.length === 2
	})
	expect((await server(page, '/feed/state')).connects).toEqual(['', '2'])
	await server(page, '/feed/emit')
	await until(
		'both applied 3',
		async () => (await a('applied')).length === 3 && (await b('applied')).length === 1,
	)
	expect(await a('applied')).toEqual([1, 2, 3])
	expect(await b('applied')).toEqual([3])
})

test('recipe 3: a version report reaches every other tab once; a tab started after the deploy learns at start', async ({
	context,
	page,
}) => {
	const a = await open(page)
	const b = await open(await context.newPage())
	await a('watchSkew')
	await b('watchSkew')
	await new Promise((resolve) => setTimeout(resolve, 200))
	expect([await a('outdated'), await b('outdated')]).toEqual([[], []])
	await server(page, '/feed/version?set=v2')
	await a('report', 'v2')
	await a('report', 'v2')
	await until('B outdated', async () => (await b('outdated')).length === 1)
	expect(await a('outdated')).toEqual(['v2'])
	expect(await b('outdated')).toEqual(['v2'])
	const c = await open(await context.newPage())
	await c('watchSkew')
	await until('C outdated at start', async () => (await c('outdated')).length === 1)
	expect(await c('outdated')).toEqual(['v2'])
})

test('recipe 4: logout reaches every other tab once; a tab started after it is logged out at start', async ({
	context,
	page,
}) => {
	const a = await open(page)
	const b = await open(await context.newPage())
	await a('watchLogout')
	await b('watchLogout')
	await new Promise((resolve) => setTimeout(resolve, 200))
	expect([await a('loggedOut'), await b('loggedOut')]).toEqual([0, 0])
	await server(page, '/feed/session?set=expired')
	expect(await a('logout')).toBe('sent')
	await until('B logged out', async () => (await b('loggedOut')) === 1)
	expect(await a('loggedOut')).toBe(0)
	const c = await open(await context.newPage())
	await c('watchLogout')
	await until('C logged out at start', async () => (await c('loggedOut')) === 1)
})
