// Raw WebDriver BiDi client for real Firefox, headless. No Playwright.
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
export const sleep = ms => new Promise(r => setTimeout(r, ms));
export const FIREFOX = '/Applications/Firefox.app/Contents/MacOS/firefox';
export const BIDI_PORT = 5419; // inside the permitted 5410-5419 range
export class Firefox {
  constructor() { this.pend = new Map(); this.id = 0; this.events = []; }
  async launch(port = BIDI_PORT) {
    this.profile = mkdtempSync(join(process.env.S8_TMP || tmpdir(), 's8-ff-'));
    // S8_BLOCKER=1: force the popup blocker pref back on in user.js (the remote agent's recommended prefs turn it off)
    this.blocker = process.env.S8_BLOCKER === '1';
    // always: stop Firefox self-updating the installed app during the spike (a fresh profile otherwise triggers an update + relaunch)
    const noUpdate = ['app.update.auto', 'app.update.enabled', 'app.update.staging.enabled', 'app.update.background.enabled', 'app.update.service.enabled', 'app.update.checkInstallTime'].map(k => `user_pref("${k}", false);`).join('\n');
    writeFileSync(join(this.profile, 'user.js'), noUpdate + '\n' + (this.blocker ? 'user_pref("dom.disable_open_during_load", true);\n' : ''));
    this.args = ['--headless', '--no-remote', '--remote-debugging-port', String(port), '--profile', this.profile, 'about:blank'];
    // detached: own process group, so only this browser tree is killed; MOZ_HEADLESS guarantees no window.
    this.proc = spawn(FIREFOX, this.args, { stdio: ['ignore', 'ignore', 'pipe'], detached: true, env: { ...process.env, MOZ_HEADLESS: '1' } });
    this.pid = this.proc.pid; this.stderr = ''; this.proc.stderr.on('data', d => { this.stderr += d; });
    let ws; const alive = () => this.proc.exitCode === null || spawnSync('pgrep', ['-f', `profile ${this.profile}`]).status === 0;
    // Firefox on a fresh profile sometimes re-execs itself (original pid exits, a new one keeps the same profile); so poll the port, not the pid.
    for (let i = 0; i < 150 && !ws; i++) {
      await sleep(200);
      try { const w = new WebSocket(`ws://127.0.0.1:${port}/session`); await new Promise((res, rej) => { w.onopen = res; w.onerror = rej; }); ws = w; } catch { ws = null; }
      if (!ws && !alive() && i > 10) throw new Error('firefox exited early: ' + this.stderr.slice(-500));
    }
    if (!ws) throw new Error('no bidi: ' + this.stderr.slice(-500));
    this.ws = ws;
    ws.onmessage = m => {
      const d = JSON.parse(m.data);
      if (d.type === 'event') { this.events.push({ ...d, _t: Date.now() }); return; }
      const p = this.pend.get(d.id); if (!p) return; this.pend.delete(d.id);
      d.type === 'error' ? p.rej(new Error(`${d.error}: ${d.message}`)) : p.res(d.result);
    };
    const s = await this.send('session.new', { capabilities: { alwaysMatch: {} } });
    this.caps = s.capabilities; this.version = s.capabilities.browserVersion; this.name = s.capabilities.browserName;
    return this;
  }
  send(method, params = {}, ms = 30000) { return new Promise((res, rej) => { const id = ++this.id; if (process.env.S8_DEBUG) console.error('->', method, JSON.stringify(params).slice(0, 120)); const to = setTimeout(() => { this.pend.delete(id); rej(new Error('bidi timeout: ' + method)); }, ms); this.pend.set(id, { res: v => { clearTimeout(to); res(v); }, rej: e => { clearTimeout(to); rej(e); } }); this.ws.send(JSON.stringify({ id, method, params })); }); }
  async newTab(url) { const { context } = await this.send('browsingContext.create', { type: 'tab' }); if (url) await this.nav(context, url); return context; }
  nav(context, url) { return this.send('browsingContext.navigate', { context, url, wait: 'complete' }); }
  back(context) { return this.send('browsingContext.traverseHistory', { context, delta: -1 }); }
  activate(context) { return this.send('browsingContext.activate', { context }); }
  async close(context) { try { await this.send('browsingContext.close', { context }); } catch {} }
  async tree() { return (await this.send('browsingContext.getTree', {})).contexts; }
  // Evaluate an expression that returns a JSON-serialisable value (stringified in page).
  async ev(context, expr, o = {}) {
    const r = await this.send('script.evaluate', { expression: `(async()=>JSON.stringify(await (${expr})))()`, target: { context }, awaitPromise: true, userActivation: !!o.act, resultOwnership: 'none' });
    if (r.type === 'exception') throw new Error('page exception: ' + (r.exceptionDetails?.text || '') + ' ' + JSON.stringify(r.exceptionDetails?.exception?.value ?? ''));
    return r.result.type === 'string' ? JSON.parse(r.result.value) : undefined;
  }
  async waitFor(context, expr, ms = 5000) { const t0 = Date.now(); let last; while (Date.now() - t0 < ms) { try { last = await this.ev(context, expr); if (last) return last; } catch (e) { last = String(e); } await sleep(25); } throw new Error('waitFor timeout: ' + expr + ' last=' + JSON.stringify(last)); }
  async shutdown() {
    try { await this.send('browser.close', {}, 2000); } catch {}
    await sleep(800);
    if (this.proc && this.proc.exitCode === null) { try { process.kill(-this.pid, 'SIGTERM'); } catch {} await sleep(1500); }
    if (this.proc && this.proc.exitCode === null) { try { process.kill(-this.pid, 'SIGKILL'); } catch {} await sleep(300); }
    try { this.ws && this.ws.close(); } catch {}
    // fallback: any process still carrying OUR unique profile path (e.g. a self-relaunch) is ours
    try { spawnSync('pkill', ['-f', `profile ${this.profile}`]); } catch {}
    await sleep(500);
    try { rmSync(this.profile, { recursive: true, force: true }); } catch {}
  }
}
