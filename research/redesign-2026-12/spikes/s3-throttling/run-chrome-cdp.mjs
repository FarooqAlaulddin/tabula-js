// Real Google Chrome, headed, spawned with NO automation/throttling flags, driven over raw CDP (node:WebSocket).
// Reason: Playwright always enables Emulation.setFocusEmulationEnabled on pages it drives, which makes background tabs report 'visible'.
// usage: node run-chrome-cdp.mjs [minutes=8]
import { spawn } from 'node:child_process';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const minutes = Number(process.argv[2] || 8);
const BASE = 'http://127.0.0.1:5313';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const profile = mkdtempSync(join(tmpdir(), 's3-chrome-'));
const PORT = 9533;
const args = [...(process.env.HEADLESS ? ['--headless=new'] : []), `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', 'about:blank'];
const proc = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', args, { stdio: 'ignore' });
let ws; const out = { which: 'chrome', chromeArgs: args, minutes };
try {
  let ver; for (let i = 0; i < 50; i++) { try { ver = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json(); break; } catch { await sleep(300); } }
  out.version = ver['Browser']; out.userAgent = ver['User-Agent'];
  ws = new WebSocket(ver.webSocketDebuggerUrl); await new Promise(r => ws.onopen = r);
  let id = 0; const pend = new Map();
  ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { const { res, rej } = pend.get(d.id); pend.delete(d.id); d.error ? rej(new Error(JSON.stringify(d.error))) : res(d.result); } };
  const send = (method, params = {}, sessionId) => new Promise((res, rej) => { const i = ++id; pend.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params, sessionId })); });
  const ev = async (targetId, expr) => { const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true }); const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true }, sessionId); await send('Target.detachFromTarget', { sessionId }); return r.result.value; };
  const mk = async url => (await send('Target.createTarget', { url, newWindow: false, background: false })).targetId;
  const T = {};
  for (const r of ['H1', 'H2', 'H3', 'H4']) { T[r] = await mk(`${BASE}/h.html?role=${r}`); await sleep(500); }
  T.F = await mk(`${BASE}/f.html`); await send('Target.activateTarget', { targetId: T.F });
  const t0 = Date.now(); out.t0 = t0;
  out.windows = {}; for (const k in T) out.windows[k] = (await send('Browser.getWindowForTarget', { targetId: T[k] })).windowId;
  await sleep(20000);
  out.earlyVis = {}; for (const k in T) out.earlyVis[k] = await ev(T[k], 'document.visibilityState');
  console.log('early visibility', JSON.stringify(out.earlyVis));
  await sleep(Math.max(0, t0 + minutes * 60000 - Date.now()));
  out.tEnd = Date.now(); out.data = {};
  for (const k in T) out.data[k] = JSON.parse(await ev(T[k], 'JSON.stringify(window.__d)'));
  try { await send('Browser.close'); } catch {}
} catch (e) { out.error = String(e); console.error(e); }
finally { await sleep(1500); if (proc.exitCode === null) proc.kill('SIGTERM'); }
writeFileSync(new URL('./out/chrome-headless.json', import.meta.url), JSON.stringify(out));
console.log('done', out.version, out.error || '');
