import { test, expect, type Page, type BrowserContext } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'

const MODE = process.env.HEADED === '1' ? 'headed' : 'headless'
const only = process.env.ONLY ? new RegExp(process.env.ONLY) : null
const resDir = path.join(__dirname, '..', 'results')
fs.mkdirSync(resDir, { recursive: true })

function rec(project: string, test: string, data: unknown) {
	const line = JSON.stringify({ project, mode: MODE, test, data })
	fs.appendFileSync(path.join(resDir, `${project}-${MODE}.jsonl`), line + '\n')
	console.log('RESULT ' + line)
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const wantTest = (name: string) => !only || only.test(name)

async function ua(page: Page) {
	const b = page.context().browser()
	return (await page.evaluate(() => navigator.userAgent)) + ' | browser.version=' + (b ? b.version() : '?')
}

async function info(page: Page) {
	return page.evaluate(async () => {
		const nav: any = performance.getEntriesByType('navigation')[0]
		const q = await navigator.locks.query()
		let nrr: unknown = null
		try { nrr = nav.notRestoredReasons === undefined ? 'unsupported' : nav.notRestoredReasons ? JSON.parse(JSON.stringify(nav.notRestoredReasons)) : null } catch (e) { nrr = 'err ' + e }
		return {
			ps: (window as any).__ps,
			navType: nav.type,
			notRestoredReasons: nrr,
			state: (window as any).__state,
			heldHere: q.held?.map((l) => l.name),
			pendingHere: q.pending?.map((l) => l.name),
		}
	})
}

async function leaveAndBack(page: Page, between?: () => Promise<void>) {
	await page.click('#go')
	await page.waitForURL('**/other.html')
	await page.waitForLoadState('load')
	if (between) await between()
	await sleep(500)
	await page.goBack({ waitUntil: 'commit', timeout: 15000 })
	await page.waitForURL(/\/(p|blank)\.html/, { waitUntil: 'commit' })
	await sleep(800)
}

async function holder(ctx: BrowserContext, name: string) {
	const h = await ctx.newPage()
	await h.goto('/blank.html')
	await h.evaluate((n) => new Promise<void>((res) => { navigator.locks.request(n, () => { res(); return new Promise(() => {}) }) }), name)
	return h
}

// ---------------- A4 ----------------
const variants: Array<[string, string]> = [
	['iv-none', 'v=iv'],
	['i-held', 'v=i'],
	['ii-waiting', 'v=ii'],
	['iii-bc', 'v=iii'],
	['i-held-release-on-persisted-pagehide', 'v=i&rel=1'],
	['ii-waiting-release-on-persisted-pagehide', 'v=ii&rel=1'],
	['i-held-release-on-any-pagehide', 'v=i&rel=2'],
	['ii-waiting-release-on-any-pagehide', 'v=ii&rel=2'],
]
for (const [name, qs] of variants) {
	test(`A4 ${name}`, async ({ context, page }, ti) => {
		test.skip(!wantTest('A4'))
		const p = ti.project.name
		if (qs.includes('v=ii')) await holder(context, 'w')
		await page.goto('/p.html?' + qs)
		await sleep(300)
		const before = await info(page)
		await leaveAndBack(page)
		const after = await info(page)
		rec(p, 'A4:' + name, { userAgent: await ua(page), before: { ps: before.ps, held: before.heldHere, pending: before.pendingHere }, after })
	})
}

// ---------------- A5 ----------------
test('A5 cached page holding lock vs waiter', async ({ context, page }, ti) => {
	test.skip(!wantTest('A5'))
	const p = ti.project.name
	await page.goto('/p.html?v=i&lock=x')
	await sleep(300)
	const q = await context.newPage()
	await q.goto('/blank.html')
	await q.evaluate(() => {
		;(window as any).__t0 = performance.now()
		;(window as any).__qg = null
		navigator.locks.request('x', () => { (window as any).__qg = performance.now() - (window as any).__t0; return new Promise(() => {}) })
	})
	await sleep(500)
	const grantedBeforeNav = await q.evaluate(() => (window as any).__qg)
	await q.evaluate(() => { (window as any).__t0 = performance.now() })
	await page.click('#go')
	await page.waitForURL('**/other.html')
	const tNav = Date.now()
	let grantAfterNavMs: number | null = null
	for (let i = 0; i < 40; i++) {
		const g = await q.evaluate(() => (window as any).__qg)
		if (g !== null) { grantAfterNavMs = Date.now() - tNav; break }
		await sleep(250)
	}
	const qFinal = await q.evaluate(async () => ({ qg: (window as any).__qg, held: (await navigator.locks.query()).held?.map((l) => l.name) }))
	await page.goBack({ waitUntil: 'commit', timeout: 15000 })
	await page.waitForURL(/\/p\.html/, { waitUntil: 'commit' })
	await sleep(1000)
	const after = await info(page)
	const qq = await q.evaluate(async () => (await navigator.locks.query()))
	rec(p, 'A5', { userAgent: await ua(page), grantedBeforeNav, grantAfterNavMs_wallclock_from_nav_commit: grantAfterNavMs, qFinal, pAfter: after, finalQuery: qq })
})

// ---------------- A7 ----------------
test('A7 frozen page', async ({ context, page }, ti) => {
	test.skip(!wantTest('A7'))
	test.skip(ti.project.name !== 'chromium' && ti.project.name !== 'chrome-real', 'CDP only')
	const p = ti.project.name
	await page.goto('/blank.html')
	await page.evaluate(() => {
		const w = window as any
		w.__got = []
		w.__held = false
		w.__bc = new BroadcastChannel('a7')
		w.__bc.onmessage = (e: MessageEvent) => w.__got.push({ n: e.data.n, at: performance.now() })
		navigator.locks.request('x', () => { w.__held = true; return new Promise(() => {}) })
	})
	await sleep(300)
	const waiter = await context.newPage()
	await waiter.goto('/blank.html')
	await waiter.evaluate(() => {
		const w = window as any
		w.__gr = null
		navigator.locks.request('x', () => { w.__gr = Date.now(); return new Promise(() => {}) })
	})
	const sender = await context.newPage()
	await sender.goto('/blank.html')
	const cdp = await context.newCDPSession(page)
	await cdp.send('Page.setWebLifecycleState', { state: 'frozen' })
	const tFreeze = Date.now()
	await sleep(500)
	await sender.evaluate(() => {
		const b = new BroadcastChannel('a7')
		for (let n = 1; n <= 10; n++) b.postMessage({ n })
		;(window as any).__b = b
	})
	await sleep(4500)
	const frozenFor = Date.now() - tFreeze
	const waiterGrantedDuringFreeze = await waiter.evaluate(() => (window as any).__gr)
	const senderView = await sender.evaluate(async () => { const q = await navigator.locks.query(); return { held: q.held?.map((l) => [l.name, l.clientId]), pending: q.pending?.map((l) => [l.name, l.clientId]) } })
	await cdp.send('Page.setWebLifecycleState', { state: 'active' })
	await sleep(1000)
	const got = await page.evaluate(() => ({ got: (window as any).__got, held: (window as any).__held }))
	const waiterAfter = await waiter.evaluate(() => (window as any).__gr)
	const nums = got.got.map((g: any) => g.n)
	rec(p, 'A7', {
		userAgent: await ua(page), frozenForMs: frozenFor, waiterGrantedDuringFreeze, waiterGrantedAfterResume: waiterAfter,
		queryDuringFreeze: senderView, receivedNumbers: nums, inOrder: nums.every((n: number, i: number) => n === i + 1), count: nums.length, stillHeldFlag: got.held,
	})
})

// ---------------- A11 ----------------
async function snap(ctx: BrowserContext) {
	const out: string[] = []
	for (const pg of ctx.pages()) out.push(pg.url().replace('http://localhost:5302', ''))
	return { count: ctx.pages().length, urls: out }
}
async function clickRes(page: Page, id: string) {
	await page.click('#' + id)
	await sleep(900)
	return page.evaluate((k) => (window as any).__r[k], id)
}
test('A11 window.open named targets', async ({ browser, contextOptions }, ti) => {
	test.skip(!wantTest('A11'))
	const p = ti.project.name
	const out: Record<string, unknown> = {}
	const mk = async () => { const c = await browser.newContext(contextOptions); const a = await c.newPage(); await a.goto('http://localhost:5302/opener.html'); return { c, a } }
	// (a)
	{
		const { c, a } = await mk()
		out.userAgent = await ua(a)
		const r1 = await clickRes(a, 'a1'); const s1 = await snap(c)
		const r2 = await clickRes(a, 'a2'); const s2 = await snap(c)
		const ledgerLoads = []
		for (const pg of c.pages()) if (pg.url().includes('ledger')) ledgerLoads.push(await pg.evaluate(() => (window as any).__loads))
		out.a = { firstOpen: r1, afterFirst: s1, secondOpenEmptyUrl: r2, afterSecond: s2, ledgerLoadCounters: ledgerLoads }
		await c.close()
	}
	// (b) independent tab, unnamed, and named ledger
	for (const named of [false, true]) {
		const { c, a } = await mk()
		const ind = await c.newPage()
		await ind.goto('http://localhost:5302/ledger.html?indep')
		if (named) await ind.evaluate(() => { window.name = 'ledger' })
		const before = await snap(c)
		const r = await clickRes(a, 'b'); const s = await snap(c)
		out[named ? 'b_independentTabNamedLedger' : 'b_independentTabUnnamed'] = { before, openResult: r, after: s }
		await c.close()
	}
	// (c)
	{
		const { c, a } = await mk()
		const r1 = await clickRes(a, 'c1'); const s1 = await snap(c)
		const r2 = await clickRes(a, 'c2'); const s2 = await snap(c)
		const r3 = await clickRes(a, 'c3'); const s3 = await snap(c)
		out.c = { noopenerFirst: r1, afterC1: s1, noopenerSecondSameName: r2, afterC2: s2, plainSameName: r3, afterC3: s3 }
		await c.close()
	}
	// (d)
	{
		const { c, a } = await mk()
		const r = await clickRes(a, 'd'); const s = await snap(c)
		out.d = { result: r, after: s }
		await c.close()
	}
	rec(p, 'A11', out)
})

// ---------------- A12 ----------------
async function receivers(ctx: BrowserContext, n: number, channel: string) {
	const pages: Page[] = []
	for (let i = 0; i < n; i++) {
		const r = await ctx.newPage()
		await r.goto('/blank.html')
		await r.evaluate((ch) => {
			const w = window as any
			w.__msgs = []
			w.__bc = new BroadcastChannel(ch)
			w.__bc.onmessage = (e: MessageEvent) => w.__msgs.push({ s: e.data.s, n: e.data.n, t: e.data.t, r: performance.timeOrigin + performance.now() })
		}, channel)
		pages.push(r)
	}
	return pages
}
function pct(a: number[], q: number) { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(q * s.length))] }
function analyze(msgs: any[], senders: string[], per: number) {
	const res: any = {}
	for (const s of senders) {
		const mine = msgs.filter((m) => m.s === s).map((m) => m.n)
		let ooo = 0
		for (let i = 1; i < mine.length; i++) if (mine[i] <= mine[i - 1]) ooo++
		const set = new Set(mine)
		res[s] = { received: mine.length, outOfOrder: ooo, missing: per - set.size, duplicates: mine.length - set.size }
	}
	return res
}
test('A12 ordering and fan-out', async ({ context, page }, ti) => {
	test.skip(!wantTest('A12'))
	const p = ti.project.name
	const rs = await receivers(context, 5, 'a12')
	const s1 = await context.newPage(); await s1.goto('/blank.html')
	const s2 = await context.newPage(); await s2.goto('/blank.html')
	const burst = (pg: Page, id: string) => pg.evaluate((sid) => {
		const b = new BroadcastChannel('a12'); (window as any).__b = b
		for (let n = 1; n <= 1000; n++) b.postMessage({ s: sid, n, t: performance.timeOrigin + performance.now() })
	}, id)
	await Promise.all([burst(s1, 'S1'), burst(s2, 'S2')])
	await sleep(2500)
	const burstRes: any[] = []
	const burstLat: number[] = []
	for (const r of rs) {
		const m = await r.evaluate(() => (window as any).__msgs)
		burstRes.push(analyze(m, ['S1', 'S2'], 1000))
		for (const x of m) burstLat.push(x.r - x.t)
	}
	// paced latency
	for (const r of rs) await r.evaluate(() => { (window as any).__msgs = [] })
	await s1.evaluate(() => new Promise<void>((res) => {
		const b = new BroadcastChannel('a12'); let n = 0
		const tick = () => { n++; b.postMessage({ s: 'P', n, t: performance.timeOrigin + performance.now() }); if (n < 200) setTimeout(tick, 10); else setTimeout(res, 100) }
		tick()
	}))
	await sleep(1000)
	const lat: number[] = []
	const pacedRes: any[] = []
	for (const r of rs) {
		const m = await r.evaluate(() => (window as any).__msgs)
		pacedRes.push(analyze(m, ['P'], 200))
		for (const x of m) lat.push(x.r - x.t)
	}
	rec(p, 'A12-order-fanout', {
		userAgent: await ua(page),
		burst2x1000_perReceiver: burstRes,
		burstLatencyMs: { n: burstLat.length, p50: pct(burstLat, 0.5), p95: pct(burstLat, 0.95), max: Math.max(...burstLat), min: Math.min(...burstLat) },
		paced200x5: { perReceiver: pacedRes, n: lat.length, p50: pct(lat, 0.5), p95: pct(lat, 0.95), max: Math.max(...lat), min: Math.min(...lat) },
	})
})
test('A12 bfcache interaction', async ({ context, page }, ti) => {
	test.skip(!wantTest('A12'))
	const p = ti.project.name
	for (const sendWhileCached of [false, true]) {
		await page.goto('/p.html?v=iii')
		await sleep(300)
		const sender = await context.newPage()
		await sender.goto('/blank.html')
		await leaveAndBack(page, async () => {
			if (sendWhileCached) {
				await sender.evaluate(() => { const b = new BroadcastChannel('bc'); for (let n = 1; n <= 5; n++) b.postMessage({ n }); (window as any).__b = b })
				await sleep(1000)
			}
		})
		const after = await info(page)
		rec(p, 'A12-bfcache-' + (sendWhileCached ? 'messages-while-cached' : 'no-messages'), { userAgent: await ua(page), ps: after.ps, navType: after.navType, notRestoredReasons: after.notRestoredReasons, received: after.state?.bcGot })
		await sender.close()
	}
})

// ---------------- A5b: timeline with an observer page ----------------
test('A5b timeline', async ({ context, page }, ti) => {
	test.skip(!wantTest('A5b'))
	const p = ti.project.name
	await page.goto('/p.html?v=i&lock=x')
	await sleep(300)
	const obs = await context.newPage(); await obs.goto('/blank.html')
	const q = await context.newPage(); await q.goto('/blank.html')
	await q.evaluate(() => { (window as any).__qg = null; navigator.locks.request('x', () => { (window as any).__qg = Date.now(); return new Promise(() => {}) }) })
	await sleep(300)
	const useObs = process.env.A5_OBS !== '0'
	const snapQ = () => !useObs ? Promise.resolve({ held: 'n/a', pending: 'n/a' }) : obs.evaluate(async () => { const s = await navigator.locks.query(); return { held: s.held?.map((l) => l.clientId.slice(0, 6)), pending: s.pending?.map((l) => l.clientId.slice(0, 6)) } })
	const t0 = Date.now()
	const timeline: unknown[] = [{ t: 0, label: 'before nav', ...(await snapQ()), qGranted: await q.evaluate(() => (window as any).__qg !== null) }]
	await page.click('#go')
	await page.waitForURL('**/other.html')
	for (let i = 0; i < 20; i++) {
		await sleep(500)
		timeline.push({ t: Date.now() - t0, label: 'P away', ...(await snapQ()), qGranted: await q.evaluate(() => (window as any).__qg !== null) })
	}
	await page.goBack({ waitUntil: 'commit', timeout: 15000 })
	await page.waitForURL(/\/p\.html/, { waitUntil: 'commit' })
	for (let i = 0; i < 6; i++) {
		await sleep(500)
		timeline.push({ t: Date.now() - t0, label: 'after back', ...(await snapQ()), qGranted: await q.evaluate(() => (window as any).__qg !== null) })
	}
	const after = await info(page)
	rec(p, 'A5b', { observerQueries: useObs, userAgent: await ua(page), timeline, pAfter: { ps: after.ps, navType: after.navType, notRestoredReasons: after.notRestoredReasons, state: after.state, heldHere: after.heldHere, pendingHere: after.pendingHere } })
})
