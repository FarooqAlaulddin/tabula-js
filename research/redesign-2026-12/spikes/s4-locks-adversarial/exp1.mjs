import { launch, run, page, sleep, freeze, unfreeze, CDP_ENGINES, BASE } from './lib.mjs'

async function setup(ctx, mode) {
	const B = await page(ctx)
	await B.evaluate(() => H.hold('tab:B'))
	const bcid = await B.evaluate(async () => (await H.snap()).held.find((l) => l[0] === 'tab:B')[1])
	const Ws = []
	for (let i = 0; i < 3; i++) {
		const w = await page(ctx)
		await w.evaluate((m) => H.watch('tab:B', m), mode)
		Ws.push(w)
	}
	const C = await page(ctx)
	const wcids = []
	for (const w of Ws) wcids.push(await w.evaluate(() => H.cid()))
	await sleep(100)
	return { B, Ws, C, bcid, wcids }
}
// C polls back-to-back (no sleep) for durMs; records state transitions of tab:B holders
const pollSrc = `async ({dur}) => {
  const out = [], t0 = Date.now(); let last = null, n = 0, maxGap = 0, prev = performance.now()
  while (Date.now() - t0 < dur) {
    const s = await navigator.locks.query(); const now = performance.now(); maxGap = Math.max(maxGap, now - prev); prev = now; n++
    const h = (s.held || []).filter((l) => l.name === 'tab:B').map((l) => l.clientId + '/' + l.mode).sort().join(',')
    const p = (s.pending || []).filter((l) => l.name === 'tab:B').length
    const sig = h + '|p' + p
    if (sig !== last) { out.push({ t: Date.now(), h, p }); last = sig }
  }
  return { out, n, maxGap }
}`

async function scenario(browser, mode, freezeIdx, holdMs) {
	let own = null
	if (process.argv[2] === 'webkit') { own = await launch('webkit'); browser = own }
	const ctx = await browser.newContext()
	const { B, Ws, C, bcid, wcids } = await setup(ctx, mode)
	let cdp = null
	if (freezeIdx !== null) cdp = await freeze(ctx, Ws[freezeIdx])
	if (holdMs) for (let i = 0; i < 3; i++) if (i !== freezeIdx) await Ws[i].evaluate(() => {}) // no-op
	const dur = freezeIdx !== null ? 3500 : 800
	const poll = C.evaluate(`(${pollSrc})({dur:${dur}})`).catch((e) => ({ err: String(e) }))
	await sleep(50)
	const tClose = Date.now()
	await B.close()
	let unfreezeAt = null
	if (cdp) { await sleep(2500); unfreezeAt = Date.now(); await unfreeze(cdp) }
	const pr = await poll
	const grants = []
	for (let i = 0; i < 3; i++) grants.push(await Ws[i].evaluate(() => window.__w.grantedAt).catch(() => 'ERR'))
	const idOf = (h) => h.split(',').filter(Boolean).map((x) => { const [c, m] = x.split('/'); return (c === bcid ? 'B' : c === wcids[0] ? 'W1' : c === wcids[1] ? 'W2' : c === wcids[2] ? 'W3' : '?') + ':' + m }).join(',')
	const states = pr.out.map((o) => ({ dt: o.t - tClose, held: idOf(o.h) || '-', pending: o.p }))
	const phantom = pr.out.filter((o) => o.h && o.h.split(',').some((x) => x.split('/')[0] !== bcid && o.t >= tClose - 5))
	const phantomNonB = states.filter((s) => s.held !== '-' && !s.held.split(',').every((x) => x.startsWith('B:')))
	const phantomExcl = states.filter((s) => s.held.split(',').some((x) => !x.startsWith('B:') && x.endsWith(':exclusive')))
	const firstFree = states.find((s) => s.dt >= -5 && s.held === '-' && s.pending === 0)
	const lastBHeld = [...states].reverse().find((s) => s.held.startsWith('B:'))
	await ctx.close().catch(() => {}); if (own) await Promise.race([own.close().catch(() => {}), sleep(5000)])
	return { mode, freezeIdx, polls: pr.n, maxPollGapMs: +pr.maxGap.toFixed(2), grantsDtMs: grants.map((g) => (typeof g === 'number' ? g - tClose : g)), unfreezeDt: unfreezeAt ? unfreezeAt - tClose : null, states, phantomCount: phantomNonB.length, phantomExclCount: phantomExcl.length, phantomStates: phantomNonB.map((s) => s.held + '@' + s.dt).slice(0, 6), freeDtMs: firstFree ? firstFree.dt : null }
}

async function bfcache(browser, mode, holdMs) {
	const ctx = await browser.newContext()
	const B = await page(ctx, '/bf.html?lock=tab:B&rel=1')
	await B.waitForFunction(() => window.__s && window.__s.ready)
	const Ws = []
	for (let i = 0; i < 3; i++) { const w = await page(ctx); await w.evaluate(([m, h]) => H.watch('tab:B', m, h), [mode, holdMs]); Ws.push(w) }
	await sleep(100)
	await B.click('#go'); await B.waitForURL('**/other.html')
	await sleep(holdMs ? 300 : 800)
	const tBack = Date.now()
	await B.goBack({ waitUntil: 'commit' }); await B.waitForURL(/bf\.html/, { waitUntil: 'commit' })
	let s = null
	for (let i = 0; i < 100; i++) { await sleep(50); s = await B.evaluate(() => JSON.parse(JSON.stringify(window.__s))).catch(() => null); if (s && s.grants && s.grants.length >= 2) break }
	const wg = []
	for (const w of Ws) wg.push(await w.evaluate(() => window.__w.grantedAt))
	const nr = await B.evaluate(() => performance.getEntriesByType('navigation')[0].notRestoredReasons ? JSON.stringify(performance.getEntriesByType('navigation')[0].notRestoredReasons.reasons) : null).catch(() => null)
	await ctx.close()
	return { mode, holdMs, persisted: s?.ps?.map((p) => p.persisted), regranted: s ? s.grants.length >= 2 : false, regrantAfterGoBackMs: s?.grants?.[1] ? s.grants[1].at - tBack : null, regrantWaitedMs: s?.grants?.[1]?.waited, watcherGrantsDtFromBack: wg.map((g) => g && g - tBack), notRestoredReasons: nr }
}

run('exp1', async (browser, engine) => {
	const res = { noFreeze: {}, freeze: [], bfcache: [] }
	for (const mode of ['exclusive', 'shared']) {
		const reps = []
		for (let i = 0; i < 20; i++) reps.push(await scenario(browser, mode, null))
		res.noFreeze[mode] = { reps: reps.length, phantomRunsAnyNonB: reps.filter((r) => r.phantomCount > 0).length, phantomRunsExclusiveNonB: reps.filter((r) => r.phantomExclCount > 0).length, phantomStatesTotal: reps.reduce((a, r) => a + r.phantomCount, 0), phantomSamples: reps.flatMap((r) => r.phantomStates).slice(0, 8), pollsMinMax: [Math.min(...reps.map((r) => r.polls)), Math.max(...reps.map((r) => r.polls))], maxPollGap: Math.max(...reps.map((r) => r.maxPollGapMs)), freeDtMs: reps.map((r) => r.freeDtMs).join(','), stateExamples: reps.slice(0, 1).map((r) => r.states.map((x) => `${x.dt}ms ${x.held} p${x.pending}`)), grantsExample: reps.slice(0, 3).map((r) => r.grantsDtMs.join('/')), neverFree: reps.filter((r) => r.freeDtMs === null).length }
	}
	if (CDP_ENGINES.includes(engine)) {
		for (const mode of ['exclusive', 'shared']) for (const fi of [0, 2]) for (let i = 0; i < 3; i++) res.freeze.push(await scenario(browser, mode, fi))
	}
	if (engine === 'chrome') {
		for (const [mode, hold] of [['exclusive', 0], ['exclusive', 1500], ['shared', 0], ['shared', 1500]]) for (let i = 0; i < 3; i++) res.bfcache.push(await bfcache(browser, mode, hold))
	}
	return res
})
