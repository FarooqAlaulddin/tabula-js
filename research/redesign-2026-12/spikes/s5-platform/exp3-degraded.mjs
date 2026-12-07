// A24: degraded participant policies + navigator.locks availability across origins/frames.
import { makeDriver, ENGINES, BASE, sleep } from './lib.mjs';
import { writeFileSync } from 'node:fs';
const LAN = process.env.LAN_ORIGIN || ''; // e.g. http://127.0.0.1:5306
const out = {};
for (const name of process.argv[2] ? process.argv[2].split(',') : ENGINES) {
  const d = await makeDriver(name); const o = out[name] = { version: d.version, policies: {}, env: {} };
  const ctx = await d.newContext('default');
  for (const policy of ['claimP1', 'claimP2']) for (const order of ['N-first', 'L-first']) {
    const L = await d.newPage(ctx, BASE + '/toy.html'), N = await d.newPage(ctx, BASE + '/toy.html');
    await d.ev(N, `Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true }); typeof navigator.locks`);
    const nHas = await d.ev(N, `typeof navigator.locks`);
    const res = {};
    const run = async (k, pg) => { res[k] = await d.ev(pg, `window.toy.${policy}('editor')`); };
    if (order === 'N-first') { await run('N', N); await run('L', L); } else { await run('L', L); await run('N', N); }
    const owners = Object.values(res).filter(r => r.status === 'owner').length;
    o.policies[`${policy} ${order}`] = { navigatorLocksInN: nHas, N: res.N, L: res.L, simultaneousOwnersOfEditor: owners };
    console.log(name, policy, order, JSON.stringify(o.policies[`${policy} ${order}`]));
    await d.closePage(L); await d.closePage(N);
  }
  // origins
  const probe = async url => { const p = await d.newPage(ctx, url); await sleep(300); const r = await d.ev(p, 'window.__probe()'); await d.closePage(p); return r; };
  o.env.http127 = await probe(BASE + '/plain.html?x=1').catch(e => 'err').then(async () => { const p = await d.newPage(ctx, BASE + '/probe.html'); await sleep(500); const r = await d.ev(p, 'window.__r'); await d.closePage(p); return r; });
  if (LAN) { try { const p = await d.newPage(ctx, LAN + '/probe.html'); await sleep(800); o.env.insecureLAN = { url: LAN, ...(await d.ev(p, 'window.__r')) }; await d.closePage(p); } catch (e) { o.env.insecureLAN = { url: LAN, error: String(e.message || e).slice(0, 200) }; } }
  else o.env.insecureLAN = 'UNTESTABLE-HERE (no LAN_ORIGIN)';
  const fr = await d.newPage(ctx, BASE + '/frames.html'); await sleep(1500);
  o.env.frames = await d.ev(fr, 'window.__msgs.map(m => m.probe)'); await d.closePage(fr);
  console.log(name, JSON.stringify(o.env)); await d.close();
}
writeFileSync(new URL('./out/exp3' + (process.env.LAN_ORIGIN ? '' : '-nolan') + '.json', import.meta.url), JSON.stringify(out, null, 1));
