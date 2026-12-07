// Unified driver: Playwright engines and real Chrome over raw CDP (headless only).
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
export const sleep = ms => new Promise(r => setTimeout(r, ms));
export const BASE = 'http://127.0.0.1:5305';
export const BASE2 = 'http://127.0.0.1:5306';
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const require = createRequire('/Users/fsa/Projects/tabula-js/package.json');

export class CdpChrome {
  constructor(label = 'real-chrome') { this.name = label; this.sess = new Map(); this.pend = new Map(); this.id = 0; this.profiles = []; }
  async launch() {
    this.profile = mkdtempSync(join(tmpdir(), 's5-chrome-'));
    const args = ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${this.profile}`, '--no-first-run', '--no-default-browser-check', 'about:blank'];
    this.args = args;
    this.proc = spawn(CHROME, args, { stdio: 'ignore' });
    let port, path;
    for (let i = 0; i < 100; i++) { try { const t = readFileSync(join(this.profile, 'DevToolsActivePort'), 'utf8').split('\n'); port = t[0]; path = t[1]; if (port) break; } catch {} await sleep(200); }
    this.ws = new WebSocket(`ws://127.0.0.1:${port}${path}`); await new Promise(r => this.ws.onopen = r);
    this.ver = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
    this.version = this.ver.Browser; this.ua = this.ver['User-Agent'];
    this.ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id && this.pend.has(d.id)) { const { res, rej } = this.pend.get(d.id); this.pend.delete(d.id); d.error ? rej(new Error(JSON.stringify(d.error))) : res(d.result); } else if (d.method && this.onEvent) this.onEvent(d); };
    return this;
  }
  send(method, params = {}, sessionId) { return new Promise((res, rej) => { const i = ++this.id; this.pend.set(i, { res, rej }); this.ws.send(JSON.stringify({ id: i, method, params, sessionId })); }); }
  async attach(targetId) { if (this.sess.has(targetId)) return this.sess.get(targetId); const { sessionId } = await this.send('Target.attachToTarget', { targetId, flatten: true }); this.sess.set(targetId, sessionId); return sessionId; }
  // driver API
  async newContext(kind) { if (kind === 'isolated') return { id: (await this.send('Target.createBrowserContext', { disposeOnDetach: false })).browserContextId }; return { id: undefined }; }
  async newPage(ctx, url, opts = {}) { const p = { browserContextId: ctx.id, url, newWindow: !!opts.newWindow || !!ctx.id }; if (!ctx.id) delete p.browserContextId; const { targetId } = await this.send('Target.createTarget', p); const pg = { targetId, ctx }; await this.waitReady(pg); return pg; }
  async waitReady(pg) { for (let i = 0; i < 100; i++) { try { if (await this.ev(pg, 'document.readyState') === 'complete') return; } catch {} await sleep(100); } }
  async ev(pg, expr, o = {}) {
    const sid = await this.attach(pg.targetId);
    const r = await this.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, userGesture: !!o.gesture }, sid);
    if (r.exceptionDetails) throw new Error('page exception: ' + JSON.stringify(r.exceptionDetails.exception?.description || r.exceptionDetails.text));
    return r.result.value;
  }
  async click(pg, x, y) { const sid = await this.attach(pg.targetId); const b = { x, y, button: 'left', clickCount: 1 }; await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }, sid); await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...b }, sid); await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...b }, sid); }
  async closePage(pg) { try { await this.send('Target.closeTarget', { targetId: pg.targetId }); } catch {} }
  async pageTargets() { return (await this.send('Target.getTargets')).targetInfos.filter(t => t.type === 'page' && !t.url.startsWith('devtools:')); }
  async pages() { return (await this.pageTargets()).length; }
  async snapshot() { return new Set((await this.pageTargets()).map(t => t.targetId)); }
  async newSince(prev, ms = 4000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { const n = (await this.pageTargets()).filter(t => !prev.has(t.targetId)); if (n.length) { const pg = { targetId: n[0].targetId, info: n[0] }; await this.waitReady(pg); return pg; } await sleep(100); } return null; }
  async close() { try { await this.send('Browser.close'); } catch {} await sleep(1000); if (this.proc.exitCode === null) this.proc.kill('SIGTERM'); await sleep(500); try { rmSync(this.profile, { recursive: true, force: true }); } catch {} }
}

export class PwEngine {
  constructor(engine) { this.engine = engine; this.name = engine; this.all = []; this.ctxs = []; }
  async launch() {
    const pw = require('@playwright/test'); this.pw = pw;
    this.browser = await pw[this.engine].launch({ headless: true });
    this.version = this.engine + ' ' + this.browser.version(); return this;
  }
  track(c) { c.on('page', p => this.all.push(p)); this.ctxs.push(c); }
  async newContext(kind) {
    if (kind === 'persistent') { const dir = mkdtempSync(join(tmpdir(), 's5-pw-')); const c = await this.pw[this.engine].launchPersistentContext(dir, { headless: true }); this.track(c); this.persistDir = dir; return { c, own: true }; }
    const c = await this.browser.newContext(); this.track(c); return { c };
  }
  async newPage(ctx, url) { const p = await ctx.c.newPage(); if (url) await p.goto(url); return p; }
  async ev(pg, expr) { return await pg.evaluate(expr); }
  async click(pg, x, y) { await pg.mouse.click(x, y); }
  async closePage(pg) { await pg.close().catch(() => {}); }
  async pages() { return this.ctxs.reduce((n, c) => n + c.pages().length, 0); }
  async snapshot() { return new Set(this.ctxs.flatMap(c => c.pages())); }
  async newSince(prev, ms = 4000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { const n = this.ctxs.flatMap(c => c.pages()).filter(p => !prev.has(p)); if (n.length) { await n[0].waitForLoadState('load').catch(() => {}); return n[0]; } await sleep(100); } return null; }
  async close() { for (const c of this.ctxs) await c.close().catch(() => {}); await this.browser.close().catch(() => {}); if (this.persistDir) rmSync(this.persistDir, { recursive: true, force: true }); }
}
export const makeDriver = async name => name === 'real-chrome' ? await new CdpChrome().launch() : await new PwEngine(name).launch();
export const ENGINES = ['chromium', 'firefox', 'webkit', 'real-chrome'];
