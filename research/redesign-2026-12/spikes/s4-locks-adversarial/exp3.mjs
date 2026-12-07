import { run, page, sleep, pct, freeze, unfreeze, CDP_ENGINES, launch } from './lib.mjs'
const N = 20
const L = (...a) => console.error(new Date().toISOString().slice(17, 23), ...a)
async function trial(_b, engine, variant, frozen, death) {
	const browser = await launch(engine)
	L('trial', variant, frozen, death)
	const ctx = await browser.newContext()
	const pages = []
	let crashEvents = []
	for (let i = 0; i < N; i++) { const p = await page(ctx); p.on('crash', () => crashEvents.push(i)); pages.push(p) }
	const heap = async (p) => p.evaluate(() => performance.memory ? performance.memory.usedJSHeapSize : null)
	const heap0 = await heap(pages[5])
	for (let i = 0; i < N; i++) await pages[i].evaluate(async (i) => { await H.hold('tab:' + i); window.__known = {}; window.__bc = new BroadcastChannel('a28')
		window.__bc.onmessage = async (e) => { const d = e.data.dead; const s = await navigator.locks.query(); if (!(s.held || []).some((l) => l.name === 'tab:' + d) && !window.__known[d]) window.__known[d] = { at: Date.now(), via: 'nudge+query' } } }, i)
	L('held done'); const tSetup = Date.now()
	for (let i = 0; i < N; i++) await pages[i].evaluate(([i, N, variant]) => {
		const watch = (j, mode) => navigator.locks.request('tab:' + j, { mode }, () => { if (!window.__known[j]) window.__known[j] = { at: Date.now(), via: 'grant' }; if (variant === 'ring') window.__bc.postMessage({ dead: j }) }).catch(() => {})
		if (variant === 'ring') watch((i + 1) % N, 'exclusive')
		else for (let j = 0; j < N; j++) if (j !== i) watch(j, variant === 'all-excl' ? 'exclusive' : 'shared')
	}, [i, N, variant])
	await sleep(500)
	const setupMs = Date.now() - tSetup; L('setup done')
	const q = await pages[5].evaluate(async () => { const s = await navigator.locks.query(); const ts = []; for (let k = 0; k < 100; k++) { const t = performance.now(); await navigator.locks.query(); ts.push(performance.now() - t) } return { held: s.held.length, pending: s.pending.length, ts } })
	L('query done'); const heap1 = await heap(pages[5])
	let cdp = null
	if (frozen) cdp = await freeze(ctx, pages[2])
	L('dying'); const t0 = Date.now()
	if (death === 'crash') { const c = await ctx.newCDPSession(pages[0]); c.send('Page.crash').catch(() => {}) } else await pages[0].close()
	let unfreezeDt = null, unfreezeErr = null
	if (frozen) { await sleep(2500); unfreezeDt = Date.now() - t0; await unfreeze(cdp).catch((e) => { unfreezeErr = e.message.slice(0, 60) }) }
	await sleep(1500)
	const known = []
	for (let i = 1; i < N; i++) { const k = await Promise.race([pages[i].evaluate(() => window.__known[0] || null), sleep(2000).then(() => null)]).catch(() => null); known.push(k ? { i, dt: k.at - t0, via: k.via } : { i, dt: null }) }
	const hOf = known.filter((k) => k.dt !== null)
	const dts = hOf.map((k) => k.dt)
	const res = { crashEvents: crashEvents.join(','), unfreezeErr, variant, frozenPage2: frozen, death, setupMs, held: q.held, pending: q.pending, queryP50: +pct(q.ts, 0.5).toFixed(2), queryP95: +pct(q.ts, 0.95).toFixed(2), queryMax: +Math.max(...q.ts).toFixed(2), heapBefore: heap0, heapAfter: heap1, unfreezeDt, knownCount: hOf.length, survivors: N - 1, knownDtMin: Math.min(...dts), knownDtMedian: pct(dts, 0.5), knownDtMax: Math.max(...dts), unknown: known.filter((k) => k.dt === null).map((k) => k.i), via: Object.fromEntries(['grant', 'nudge+query'].map((v) => [v, hOf.filter((k) => k.via === v).length])), frozenKnownDt: frozen ? known.find((k) => k.i === 2).dt : null, preUnfreezeKnown: frozen ? hOf.filter((k) => k.dt < unfreezeDt).length : null }
	if (frozen && cdp) await unfreeze(cdp).catch(() => {})
	await Promise.race([browser.close().catch(() => {}), sleep(8000)])
	return res
}
run('exp3', async (browser, engine) => {
	const rows = []
	// baseline: 20 held locks, no watchers
	for (const variant of ['all-excl', 'all-shared', 'ring']) {
		rows.push(await trial(browser, engine, variant, false, 'close'))
		if (CDP_ENGINES.includes(engine)) { rows.push(await trial(browser, engine, variant, false, 'crash')); rows.push(await trial(browser, engine, variant, true, 'close')); rows.push(await trial(browser, engine, variant, true, 'crash')) }
	}
	return { rows, summary: rows.map((r) => JSON.stringify(r)).join('\n') }
})
