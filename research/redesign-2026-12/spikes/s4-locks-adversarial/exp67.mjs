import { run, page, sleep, BASE } from './lib.mjs'
// A30 first half + A5 isolation, real Chrome only
async function a30(browser, rel) {
	const ctx = await browser.newContext()
	const P = await page(ctx, `/bf.html?lock=x&rel=${rel}`)
	await P.waitForFunction(() => window.__s && window.__s.ready)
	const before = await P.evaluate(() => ({ cidLoad: __s.cidLoad, heldCidLoad: __s.heldCidLoad }))
	await P.click('#go'); await P.waitForURL('**/other.html')
	const otherCid = await P.evaluate(() => H.cid())
	await sleep(300)
	await P.goBack({ waitUntil: 'commit' }); await P.waitForURL(/bf\.html/, { waitUntil: 'commit' })
	let s = null
	for (let i = 0; i < 60; i++) { await sleep(50); s = await P.evaluate(() => JSON.parse(JSON.stringify(window.__s))).catch(() => null); if (s && (s.ps.length > 1 || (s.ps.length === 1 && i > 10 && s.ready && s.ps[0].persisted === false && s.cidLoad)) && (s.cidShow || !s.ps.some((p) => p.persisted)) && (rel !== 1 || s.heldCidAfterReacq || !s.ps.some((p) => p.persisted))) break }
	await ctx.close()
	return { rel, persisted: s.ps.map((p) => p.persisted), cidLoad: before.cidLoad?.slice(0, 8), heldCidLoad: before.heldCidLoad?.slice(0, 8), otherPageCid: otherCid.slice(0, 8), cidShow: s.cidShow?.slice(0, 8), heldCidShow: s.heldCidShow?.slice(0, 8), heldCidAfterReacq: s.heldCidAfterReacq?.slice(0, 8), grants: s.grants.map((g) => g.tag + ':' + g.waited + 'ms'), sameBeforeAfter: s.ps.some((p) => p.persisted) ? (before.cidLoad === s.cidShow) : 'n/a (not persisted; new document)', sameHeldClientId: s.ps.some((p) => p.persisted) ? before.heldCidLoad === (s.heldCidAfterReacq || s.heldCidShow) : 'n/a' }
}
async function a5(browser, variant, hold) {
	const ctx = await browser.newContext()
	const P = await page(ctx, '/bf.html?lock=x&rel=0')
	await P.waitForFunction(() => window.__s && window.__s.ready)
	const Q = await page(ctx)
	await Q.evaluate(() => { window.__qg = null; navigator.locks.request('x', () => { window.__qg = Date.now(); return new Promise(() => {}) }) })
	const O = await page(ctx)
	await sleep(300)
	await P.click('#go'); await P.waitForURL('**/other.html')
	const tNav = Date.now()
	let qAt = null, qDone = false
	let grant = null
	for (let i = 0; i < 28; i++) { // 7 s at 250 ms
		await sleep(250)
		if (!qDone && Date.now() - tNav >= 2000) {
			qDone = true; qAt = Date.now() - tNav
			if (variant === 'ii-third-page') await O.evaluate(() => navigator.locks.query())
			if (variant === 'iii-Q-itself') await Q.evaluate(() => navigator.locks.query())
		}
		const g = await Q.evaluate(() => window.__qg)
		if (g !== null) { grant = g - tNav; break }
	}
	await P.goBack({ waitUntil: 'commit' }); await P.waitForURL(/bf\.html/, { waitUntil: 'commit' })
	await sleep(1200)
	const r = await P.evaluate(() => { const n = performance.getEntriesByType('navigation')[0]; return { ps: window.__s?.ps?.map((p) => p.persisted), navType: n.type, reasons: n.notRestoredReasons ? JSON.stringify(n.notRestoredReasons.reasons) : null } })
	const qg = await Q.evaluate(() => window.__qg)
	await ctx.close()
	return { variant, queryAtMs: variant.startsWith('i-') ? null : qAt, qGrantedMsAfterNavCommit: grant, qGrantedAtEnd: qg !== null, pPersistedOnBack: r.ps, pReasons: r.reasons, navType: r.navType }
}
run('exp67', async (browser, engine) => {
	if (engine !== 'chrome') throw new Error('chrome only')
	const a30rows = [], a5rows = []
	for (const rel of [1, 0]) for (let i = 0; i < 5; i++) a30rows.push(await a30(browser, rel))
	for (const v of ['i-nobody', 'ii-third-page', 'iii-Q-itself']) for (let i = 0; i < 3; i++) a5rows.push(await a5(browser, v))
	return { a30rows, a5rows, summary: { a30: a30rows.map((r) => JSON.stringify(r)).join('\n'), a5: a5rows.map((r) => JSON.stringify(r)).join('\n') } }
})
