import { run, page, sleep, freeze, unfreeze, BASE } from './lib.mjs'
import http from 'node:http'
const getLog = () => fetch(BASE + '/log').then((r) => r.json())
const reset = () => fetch(BASE + '/reset')
const AEV = `window.__ev = []; window.__t = (t) => __ev.push([t, Date.now(), Math.round(performance.now())]); setInterval(() => __t('tick'), 100);`

// Exp 4: steal vs frozen holder (no fetch)
async function a29(browser, mode) {
	const ctx = await browser.newContext()
	const A = await page(ctx), B = await page(ctx)
	await A.evaluate(`${AEV}; navigator.locks.request('x', () => { __t('granted'); return new Promise(() => {}) }).then(() => __t('resolved'), (e) => __t('rejected:' + e.name)); 0`)
	await sleep(450)
	const acid = await A.evaluate(async () => (await H.snap()).held.find((l) => l[0] === 'x')[1])
	const bcid = await B.evaluate(() => H.cid())
	let cdp = null
	if (mode === 'frozen') cdp = await freeze(ctx, A)
	await sleep(300)
	const tSteal = Date.now()
	const r = await B.evaluate(async () => { const t0 = Date.now(); let g = null; navigator.locks.request('x', { steal: true }, () => { g = Date.now(); return new Promise(() => {}) }).catch(() => {}); for (let i = 0; i < 2000 && g === null; i++) await H.sleep(1); const s = await H.snap(); return { grantMs: g === null ? null : g - t0, held: s.held.filter((l) => l[0] === 'x'), pending: s.pending.filter((l) => l[0] === 'x') } })
	const lab = (c) => (c === acid ? 'A' : c === bcid ? 'B' : '?')
	const state = { grantMs: r.grantMs, held: r.held.map((l) => lab(l[1]) + ':' + l[2]), pending: r.pending.length }
	let tUn = null, ev
	if (mode === 'frozen') { await sleep(2000); tUn = Date.now(); await unfreeze(cdp); await sleep(800); ev = await A.evaluate(() => window.__ev) }
	else { await sleep(800); ev = await A.evaluate(() => window.__ev) }
	const ref = tUn ?? tSteal
	const after = ev.filter((e) => e[1] >= ref - 3).slice(0, 8).map((e) => `${e[0]}@+${e[1] - ref}ms`)
	const iRej = ev.findIndex((e) => e[0].startsWith('rejected'))
	const ticksBeforeRejectAfterRef = ev.filter((e, i) => i < iRej && e[0] === 'tick' && e[1] >= ref - 3).length
	const ticksDuringFreeze = tUn ? ev.filter((e) => e[0] === 'tick' && e[1] > tSteal - 300 && e[1] < tUn - 5).length : null
	const rejectDt = iRej >= 0 ? ev[iRej][1] - ref : null
	await ctx.close()
	return { mode, state, rejectAt: ev[iRej]?.[0], rejectDtFromUnfreezeOrSteal: rejectDt, ticksBeforeRejectAfterRef, ticksLoggedDuringFreeze: ticksDuringFreeze, firstEventsAfter: after.join(' ') }
}

// Exp 5: A holds x, fetch(slow 3s), then second fetch effect. Steal/unfreeze timings vary.
async function a21(browser, mode, unfreezeAfterMs) {
	await reset()
	const id = 'r' + Math.random().toString(36).slice(2, 7)
	const ctx = await browser.newContext()
	const A = await page(ctx), B = await page(ctx)
	await A.evaluate(`${AEV}; window.__id = '${id}'; navigator.locks.request('x', async () => { __t('granted'); __t('fetch1-start'); const r = await fetch('/slow?id=' + __id); __t('fetch1-done'); await fetch('/effect?id=' + __id + '&n=2'); __t('effect2-done') }).then(() => __t('resolved'), (e) => __t('rejected:' + e.name)); 0`)
	await sleep(400)
	const t0 = Date.now() - 400 // approx fetch start
	let cdp = null
	if (mode === 'frozen') cdp = await freeze(ctx, A)
	await sleep(200)
	const tSteal = Date.now()
	const g = await B.evaluate(async () => { const t = Date.now(); let g = null; navigator.locks.request('x', { steal: true }, () => { g = Date.now(); return new Promise(() => {}) }).catch(() => {}); for (let i = 0; i < 2000 && g === null; i++) await H.sleep(1); return g === null ? null : g - t })
	let tUn = null
	if (mode === 'frozen') { await sleep(Math.max(0, unfreezeAfterMs - 200)); tUn = Date.now(); await unfreeze(cdp) }
	await sleep(4500)
	const ev = await A.evaluate(() => window.__ev.filter((e) => e[0] !== 'tick'))
	const log = (await getLog()).filter((l) => l.id === id)
	const slowArrive = log.find((l) => l.path === 'slow' && l.ev === 'arrive')?.at
	const slowResp = log.find((l) => l.path === 'slow' && l.ev === 'respond')?.at
	const eff = log.find((l) => l.path === 'effect')?.at
	await ctx.close()
	return { mode, unfreezeAfterStealMs: unfreezeAfterMs, stealGrantMs: g, aEvents: ev.map((e) => `${e[0]}@${e[1] - slowArrive}`).join(' '), serverSlowArrive: 0, serverSlowRespondMs: slowResp - slowArrive, serverEffectArriveMs: eff ? eff - slowArrive : null, stealAtMs: tSteal - slowArrive, unfreezeAtMs: tUn ? tUn - slowArrive : null, effectLandedAfterSteal: eff ? eff > tSteal : false }
}
run('exp45', async (browser, engine) => {
	const a29rows = [], a21rows = []
	for (let i = 0; i < 10; i++) a29rows.push(await a29(browser, 'frozen'))
	for (let i = 0; i < 3; i++) a29rows.push(await a29(browser, 'control-nofreeze'))
	for (const [m, u] of [['frozen', 4500], ['frozen', 1500], ['control-nofreeze', 0]]) for (let i = 0; i < 3; i++) a21rows.push(await a21(browser, m, u))
	return { a29rows, a21rows, summary: { a29: a29rows.map((r) => JSON.stringify(r)).join('\n'), a21: a21rows.map((r) => JSON.stringify(r)).join('\n') } }
})
