// Lane 2, G22 mixed deployment: a page running the published 0.5.0 artifact next to a
// page running 1.0, same origin, one namespace, in real Chromium, Firefox and WebKit.
// They exclude each other on the leader and on every role through the shared names;
// the 1.0 page reads a 0.5 owner as owned with epochId null, and the 0.5 page is excluded
// by a 1.0 owner it cannot name (conflict, owner null).
import { type Page, expect, test } from '@playwright/test'

type Api = Record<string, (...args: unknown[]) => unknown>

async function page05(page: Page) {
	await page.goto('/legacy.html')
	await page.waitForFunction(() => (window as any).__ready === true)
	return (name: string, ...args: unknown[]) =>
		page.evaluate(
			([op, params]) => ((window as any).__legacy as Api)[op as string](...(params as unknown[])),
			[name, args] as const,
		)
}

async function page10(page: Page) {
	await page.goto('/')
	await page.waitForFunction(() => (window as any).__ready === true)
	return (name: string, ...args: unknown[]) =>
		page.evaluate(
			([op, params]) => ((window as any).__agent as Api)[op as string](...(params as unknown[])),
			[name, args] as const,
		)
}

async function until(what: string, cond: () => Promise<boolean>, within = 10_000) {
	const start = Date.now()
	while (Date.now() - start < within) {
		if (await cond()) return
		await new Promise((resolve) => setTimeout(resolve, 50))
	}
	throw new Error(`timed out waiting for ${what}`)
}

const held = (page: Page, name: string) =>
	page.evaluate(async (n) => {
		const table = await navigator.locks.query()
		return (table.held ?? []).filter((l) => l.name === n).map((l) => l.clientId ?? '')
	}, name)

const OTHER_OWNER = { kind: 'owned', epochId: null, self: false }
let counter = 0
const unique = () => `mixed-${Date.now().toString(36)}-${++counter}`

test.describe.configure({ mode: 'serial' })

test('G22: a 0.5.0 leader excludes the 1.0 leader, which reads it as owned with epochId null, then takes over', async ({
	context,
	page,
}) => {
	const ns = unique()
	const old = await page05(page)
	expect(await old('create', ns)).toBe(true)
	await until('0.5.0 leads', async () => (await old('isLeader')) === true)
	const fresh = await page10(await context.newPage())
	expect((await fresh('create', ns)) as { ok: boolean }).toMatchObject({ ok: true })
	expect(await fresh('ready', ns)).toEqual({
		locks: 'supported',
		query: 'supported',
		channel: 'supported',
	})
	await fresh('leaderRun', ns)
	await until('1.0 reads the 0.5.0 leader', async () => {
		const owner = await fresh('leaderOwner', ns)
		return JSON.stringify(owner) === JSON.stringify(OTHER_OWNER)
	})
	expect(await held(page, `tabula-js:v1:${ns}:leader`)).toHaveLength(1)
	expect(await fresh('leaderLog', ns)).toEqual([])
	expect(await old('isLeader')).toBe(true)

	await old('destroy')
	await until('the 1.0 task starts', async () =>
		((await fresh('leaderLog', ns)) as string[]).includes('start'),
	)
	expect(await fresh('leaderOwner', ns)).toMatchObject({ kind: 'owned', self: true })
})

test('G22: a 1.0 leader excludes a 0.5.0 tab, which leads once 1.0 stops', async ({
	context,
	page,
}) => {
	const ns = unique()
	const fresh = await page10(page)
	expect((await fresh('create', ns)) as { ok: boolean }).toMatchObject({ ok: true })
	await fresh('ready', ns)
	await fresh('leaderRun', ns)
	await until('1.0 leads', async () =>
		((await fresh('leaderLog', ns)) as string[]).includes('start'),
	)
	const old = await page05(await context.newPage())
	expect(await old('create', ns)).toBe(true)
	await new Promise((resolve) => setTimeout(resolve, 300))
	expect(await old('isLeader')).toBe(false)
	expect(await held(page, `tabula-js:v1:${ns}:leader`)).toHaveLength(1)

	await fresh('leaderStop', ns)
	await until('0.5.0 leads', async () => (await old('isLeader')) === true)
	expect(await fresh('leaderOwner', ns)).toEqual(OTHER_OWNER)
	await old('destroy')
})

test('G22: roles exclude across versions in both directions', async ({ context, page }) => {
	const ns = unique()
	const old = await page05(page)
	expect(await old('create', ns)).toBe(true)
	const fresh = await page10(await context.newPage())
	expect((await fresh('create', ns)) as { ok: boolean }).toMatchObject({ ok: true })
	await fresh('ready', ns)

	expect(await old('claim', 'editor')).toBe('claimed')
	expect(await held(page, `tabula-js:v1:${ns}:view:editor`)).toHaveLength(1)
	expect(await fresh('claim', ns, 'editor')).toEqual({ status: 'held', owner: OTHER_OWNER })
	await until('1.0 reads the 0.5.0 owner', async () => {
		const owner = await fresh('roleOwner', ns, 'editor')
		return JSON.stringify(owner) === JSON.stringify(OTHER_OWNER)
	})

	expect(await fresh('claim', ns, 'viewer')).toEqual({ status: 'claimed' })
	// A 0.5 tab owns at most one view, so a second 0.5 page tries the 1.0-held role.
	const other = await page05(await context.newPage())
	expect(await other('create', ns)).toBe(true)
	expect(await other('claim', 'viewer')).toBe('conflict')
	// 0.5 builds its owner view from its own broadcasts, which 1.0 does not send: it is
	// excluded but cannot name the 1.0 owner (G22 Limits).
	expect(await other('probe', 'viewer')).toEqual({ status: 'conflict', owner: null, listed: false })
	await other('destroy')

	await old('release', 'editor')
	// A 0.5 tab sends no 1.0 nudge and holds no membership lock, so its release is seen
	// at the next refresh: a lifecycle event or the backstop (15 s while visible, G5).
	await until(
		'editor vacant for 1.0 within the backstop',
		async () => ((await fresh('roleOwner', ns, 'editor')) as { kind: string }).kind === 'vacant',
		20_000,
	)
	expect(await fresh('claim', ns, 'editor')).toEqual({ status: 'claimed' })
	await old('destroy')
})
