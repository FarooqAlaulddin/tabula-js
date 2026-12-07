import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
export const sleep = ms => new Promise(r => setTimeout(r, ms));
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
export class Chrome {
  constructor() { this.sess = new Map(); this.pend = new Map(); this.id = 0; }
  async launch() {
    this.profile = mkdtempSync(join(tmpdir(), 's7-chrome-'));
    const args = ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${this.profile}`, '--no-first-run', '--no-default-browser-check', 'about:blank'];
    this.args = args; this.proc = spawn(CHROME, args, { stdio: 'ignore' });
    let port, path;
    for (let i = 0; i < 100; i++) { try { const t = readFileSync(join(this.profile, 'DevToolsActivePort'), 'utf8').split('\n'); port = t[0]; path = t[1]; if (port) break; } catch {} await sleep(200); }
    this.ws = new WebSocket(`ws://127.0.0.1:${port}${path}`); await new Promise(r => this.ws.onopen = r);
    this.ver = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json(); this.version = this.ver.Browser;
    this.ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id && this.pend.has(d.id)) { const { res, rej } = this.pend.get(d.id); this.pend.delete(d.id); d.error ? rej(new Error(JSON.stringify(d.error))) : res(d.result); } };
    return this;
  }
  send(method, params = {}, sessionId) { return new Promise((res, rej) => { const i = ++this.id; this.pend.set(i, { res, rej }); this.ws.send(JSON.stringify({ id: i, method, params, sessionId })); }); }
  async attach(targetId) { if (this.sess.has(targetId)) return this.sess.get(targetId); const { sessionId } = await this.send('Target.attachToTarget', { targetId, flatten: true }); this.sess.set(targetId, sessionId); return sessionId; }
  async detach(targetId) { const s = this.sess.get(targetId); if (!s) return; this.sess.delete(targetId); try { await this.send('Target.detachFromTarget', { sessionId: s }); } catch {} }
  async ev(pg, expr, o = {}) {
    const sid = await this.attach(pg.targetId);
    const r = await this.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, userGesture: !!o.gesture }, sid);
    if (r.exceptionDetails) throw new Error('page exception: ' + JSON.stringify(r.exceptionDetails.exception?.description || r.exceptionDetails.text));
    return r.result.value;
  }
  async logs(pg) { return JSON.parse(await this.ev(pg, 'JSON.stringify({L:window.__L,T:window.__T})')); }
  async waitFor(pg, pred, ms = 5000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { const l = await this.logs(pg); if (pred(l)) return l; } catch {} await sleep(50); } throw new Error('waitFor timeout'); }
  async newPage(url) { const { targetId } = await this.send('Target.createTarget', { url, newWindow: false }); const pg = { targetId }; for (let i = 0; i < 100; i++) { try { if (await this.ev(pg, 'document.readyState') === 'complete') return pg; } catch {} await sleep(100); } return pg; }
  async activate(pg) { await this.send('Target.activateTarget', { targetId: pg.targetId }); }
  async closePage(pg) { this.sess.delete(pg.targetId); try { await this.send('Target.closeTarget', { targetId: pg.targetId }); } catch {} }
  async freezeCdp(pg) { const sid = await this.attach(pg.targetId); await this.send('Page.enable', {}, sid); await this.send('Page.setWebLifecycleState', { state: 'frozen' }, sid); }
  async resumeCdp(pg) { const sid = await this.attach(pg.targetId); await this.send('Page.setWebLifecycleState', { state: 'active' }, sid); }
  // chrome://discards helpers (S5 A23 recipe)
  async setupDiscards() {
    const deep = `const walk = (r, o = []) => { for (const e of r.querySelectorAll('*')) { o.push(e); if (e.shadowRoot) walk(e.shadowRoot, o); } return o; };`; this.deep = deep;
    const U = { targetId: (await this.send('Target.createTarget', { url: 'chrome://chrome-urls/' })).targetId }; await sleep(2000);
    await this.ev(U, `(() => { ${deep} walk(document).find(e => e.tagName === 'CR-BUTTON' && /Enable internal/.test(e.textContent)).click(); })()`, { gesture: true }); await sleep(1000); await this.closePage(U);
    this.D = { targetId: (await this.send('Target.createTarget', { url: 'chrome://discards/' })).targetId }; await sleep(3000); return this.D;
  }
  rowText(marker) { return this.ev(this.D, `(() => { ${this.deep} const dt = walk(document).find(e => e.tagName === 'DISCARDS-TAB'); return [...dt.shadowRoot.querySelectorAll('tbody tr')].map(r => r.innerText.replace(/\\s+/g,' ')).filter(t => t.includes(${JSON.stringify(marker)})); })()`); }
  clickAction(marker, label) { return this.ev(this.D, `(() => { ${this.deep} const dt = walk(document).find(e => e.tagName === 'DISCARDS-TAB'); const row = [...dt.shadowRoot.querySelectorAll('tbody tr')].find(r => r.innerText.includes(${JSON.stringify(marker)})); if (!row) return 'no row'; const els = [...row.querySelectorAll('*')].filter(e => e.children.length === 0 && e.textContent.trim() === ${JSON.stringify(label)}); if (!els.length) return 'no action ' + row.innerText.replace(/\\s+/g,' '); els[0].click(); return 'clicked ' + els[0].tagName; })()`, { gesture: true }); }
  async close() { try { await this.send('Browser.close'); } catch {} await sleep(1000); if (this.proc.exitCode === null) this.proc.kill('SIGTERM'); await sleep(500); try { rmSync(this.profile, { recursive: true, force: true }); } catch {} }
}
