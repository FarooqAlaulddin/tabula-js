import { chromium, firefox, webkit } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
export const BASE = 'http://127.0.0.1:5304'
export const dir = path.dirname(fileURLToPath(import.meta.url))
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
export const ENGINES = ['chromium', 'chrome', 'firefox', 'webkit']
export const CDP_ENGINES = ['chromium', 'chrome']
// HARD RULE: headless only. headless is hard-coded true, never configurable.
export async function launch(engine) {
	const args = { headless: true }
	if (engine === 'chromium') return chromium.launch({ ...args, ignoreDefaultArgs: ['--disable-back-forward-cache'] })
	if (engine === 'chrome') return chromium.launch({ ...args, channel: 'chrome', ignoreDefaultArgs: ['--disable-back-forward-cache'] })
	if (engine === 'firefox') return firefox.launch(args)
	if (engine === 'webkit') return webkit.launch(args)
	throw new Error('engine ' + engine)
}
export async function page(ctx, url = '/blank.html') { const p = await ctx.newPage(); await p.goto(BASE + url); return p }
// Page.setWebLifecycleState frozen is a NO-OP in headless Chromium 145 and Chrome 158 (timers keep ticking, no freeze
// lifecycle event; see RESULTS-S4). The stand-in is Debugger.pause: the renderer main thread is blocked, so no JS
// (timers, lock callbacks, message handlers, promise reactions) runs until Debugger.resume. Same name kept for call sites.
export async function freeze(ctx, p) {
	const c = await ctx.newCDPSession(p)
	await c.send('Debugger.enable')
	const paused = new Promise((r) => c.once('Debugger.paused', r))
	c.send('Debugger.pause').catch(() => {})
	await Promise.race([paused, sleep(3000).then(() => { throw new Error('pause did not take effect') })])
	return c
}
export async function unfreeze(c) { await c.send('Debugger.resume') }
export function pct(a, p) { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)] }
export function save(name, engine, data) { fs.writeFileSync(path.join(dir, 'out', `${name}-${engine}.json`), JSON.stringify(data, null, 1)) }
export async function run(name, fn) {
	const engine = process.argv[2]
	const b = await launch(engine)
	const version = b.version()
	console.log(`## ${name} ${engine} ${version}`)
	try { const data = await fn(b, engine); save(name, engine, { engine, version, ...data }); console.log(JSON.stringify(data.summary ?? data, null, 1)) }
	catch (e) { console.log('ERROR', e.stack); save(name, engine, { engine, version, error: String(e.stack) }) }
	finally { await b.close().catch(() => {}) }
}
