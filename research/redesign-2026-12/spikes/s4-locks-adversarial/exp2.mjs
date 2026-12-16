import { run, page, sleep, pct } from './lib.mjs'
run('exp2', async (browser, engine) => {
	const ctx = await browser.newContext()
	const A = await page(ctx), B = await page(ctx)
	await B.evaluate(() => {
		const bc = new BroadcastChannel('a27')
		window.__rec = {}
		bc.onmessage = async (e) => {
			if (e.data.t !== 'nudge') return
			const s = await navigator.locks.query()
			const stale = (s.held || []).some((l) => l.name === 'x')
			let freeAfter = null
			if (stale) { for (let k = 0; k < 2000; k++) { await new Promise((r) => setTimeout(r, 0)); const s2 = await navigator.locks.query(); if (!(s2.held || []).some((l) => l.name === 'x')) { freeAfter = k + 1; break } } }
			bc.postMessage({ t: 'ack', i: e.data.i, v: e.data.v, stale, freeAfterTimeouts: freeAfter })
		}
	})
	const out = {}
	for (const v of ['v0-nudge-before-release', 'v1-nudge-after-resolve-same-task', 'v2-nudge-in-request-then']) {
		out[v] = await A.evaluate(async ([v, N]) => {
			const bc = new BroadcastChannel('a27')
			const acks = new Map()
			bc.onmessage = (e) => { if (e.data.t === 'ack') { const f = acks.get(e.data.i); if (f) f(e.data) } }
			let stale = 0, errs = 0; const fa = []
			for (let i = 0; i < N; i++) {
				let release
				const granted = new Promise((g) => { window.__outer = navigator.locks.request('x', () => { g(); return new Promise((r) => (release = r)) }) })
				await granted
				const ack = new Promise((r) => acks.set(i, r))
				if (v.startsWith('v0')) { bc.postMessage({ t: 'nudge', i, v }); release() }
				else if (v.startsWith('v1')) { release(); bc.postMessage({ t: 'nudge', i, v }) }
				else { release(); window.__outer.then(() => bc.postMessage({ t: 'nudge', i, v })) }
				const a = await Promise.race([ack, new Promise((r) => setTimeout(() => r({ timeout: true }), 3000))])
				if (a.timeout) errs++; else if (a.stale) { stale++; fa.push(a.freeAfterTimeouts) }
				await window.__outer.catch(() => {})
			}
			bc.close()
			return { runs: N, stale, timeouts: errs, staleFreeAfterSetTimeout0Polls: fa.slice(0, 20) }
		}, [v, 200])
	}
	await ctx.close()
	return { summary: out, out }
})
