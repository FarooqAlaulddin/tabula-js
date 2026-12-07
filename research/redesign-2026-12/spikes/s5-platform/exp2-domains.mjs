// A22: coordination domains. Pairs per engine; per pair: lock exclusion, query visibility, BroadcastChannel, named-target reuse.
import { makeDriver, ENGINES, BASE, sleep } from './lib.mjs';
import { writeFileSync } from 'node:fs';
const only = process.argv[2] ? process.argv[2].split(',') : ENGINES;
const J = x => JSON.stringify(x);

async function lockAndBc(d, X, Y) {
  const r = {};
  await d.ev(X, `(async () => { window.__held = false; navigator.locks.request('s5-excl', () => new Promise(res => { window.__held = true; window.__rel = res; })); for (let i = 0; i < 50 && !window.__held; i++) await new Promise(r => setTimeout(r, 20)); return window.__held; })()`);
  r.exclusion = await d.ev(Y, `navigator.locks.request('s5-excl', { ifAvailable: true }, l => l === null ? 'excluded' : 'granted')`);
  const q = await d.ev(Y, `(async () => { const s = await navigator.locks.query(); return { saw: s.held.some(h => h.name === 's5-excl'), heldNames: s.held.map(h => h.name), clientIds: s.held.map(h => h.clientId) }; })()`);
  r.querySeesOther = q.saw;
  await d.ev(Y, `(() => { window.__bcm = []; window.__bcy = new BroadcastChannel('s5-bc'); window.__bcy.onmessage = e => window.__bcm.push(e.data); return 1; })()`);
  await d.ev(X, `(() => { window.__bcx = new BroadcastChannel('s5-bc'); return 1; })()`);
  await sleep(100);
  await d.ev(X, `window.__bcx.postMessage('hi-from-X')`);
  await sleep(600);
  r.bcCrosses = (await d.ev(Y, 'window.__bcm')).includes('hi-from-X');
  await d.ev(X, `window.__rel && window.__rel()`);
  return r;
}
async function named(d, X, Y, tag) {
  const snap = await d.snapshot();
  const w1 = await d.ev(X, `(() => { window.__w1 = window.open('${BASE}/blank.html?n1', 's5-tgt'); return window.__w1 === null ? 'null' : 'window'; })()`, { gesture: true });
  const P = await d.newSince(snap, 3000); const n1 = await d.pages(); await sleep(300);
  const snap2 = await d.snapshot();
  const w2 = await d.ev(Y, `(() => { const w = window.open('${BASE}/blank.html?n2', 's5-tgt'); return w === null ? 'null' : 'window'; })()`, { gesture: true });
  const P2 = await d.newSince(snap2, 2000); await sleep(500); const n2 = await d.pages();
  let loc = null; if (P) { try { loc = await d.ev(P, 'location.search'); } catch (e) { loc = 'err'; } }
  const res = { firstOpen: w1, firstPageAppeared: !!P, secondOpen: w2, newPageOnSecond: !!P2, pagesBefore: n1, pagesAfter: n2, firstPopupLocationAfter: loc, reused: !P2 && loc === '?n2' };
  if (P2) await d.closePage(P2); if (P) await d.closePage(P);
  return res;
}
const out = {};
for (const name of only) {
  const d = await makeDriver(name); const o = out[name] = { version: d.version, pairs: {} };
  const mk = async (ctxKind, label, fn) => { if (process.argv[3] && !new RegExp(process.argv[3]).test(label)) return; try { o.pairs[label] = await fn(); } catch (e) { o.pairs[label] = { error: String(e.message || e) }; } console.log(name, label, J(o.pairs[label])); };
  const def = await d.newContext('default');
  await mk('default', 'P1 two pages, one context', async () => {
    const X = await d.newPage(def, BASE + '/plain.html'), Y = await d.newPage(def, BASE + '/plain.html');
    const r = await lockAndBc(d, X, Y); r.named = await named(d, X, Y); await d.closePage(X); await d.closePage(Y); return r; });
  const iso1 = await d.newContext('isolated'), iso2 = await d.newContext('isolated');
  await mk('isolated', 'P2 two separate contexts', async () => {
    const X = await d.newPage(iso1, BASE + '/plain.html'), Y = await d.newPage(iso2, BASE + '/plain.html');
    const r = await lockAndBc(d, X, Y); r.named = await named(d, X, Y); await d.closePage(X); await d.closePage(Y); return r; });
  if (name === 'real-chrome') {
    await mk('default', 'P1b two pages, two windows (default profile)', async () => {
      const X = await d.newPage(def, BASE + '/plain.html'), Y = await d.newPage(def, BASE + '/plain.html', { newWindow: true });
      const r = await lockAndBc(d, X, Y); r.named = await named(d, X, Y); await d.closePage(X); await d.closePage(Y); return r; });
    o.pairs['P3 launchPersistentContext'] = { note: 'N/A: a raw-CDP real Chrome default context IS a persistent profile; P1/P1b cover it' };
  } else {
    await mk('persistent', 'P3 launchPersistentContext two pages', async () => {
      const pd = await makeDriver(name); try { const pc = await pd.newContext('persistent');
        const X = await pd.newPage(pc, BASE + '/plain.html'), Y = await pd.newPage(pc, BASE + '/plain.html');
        const r = await lockAndBc(pd, X, Y); r.named = await named(pd, X, Y); return r; } finally { await pd.close(); } });
  }
  // COOP pairs. opener X (coopX) opens Z (coopZ) by name; then X re-opens same name.
  for (const [label, xq, zq] of [['P4a COOP->COOP same-origin', '?coop=1', '&coop=1'], ['P4b COOP->non-COOP same-origin', '?coop=1', ''], ['P4c non-COOP->COOP same-origin', '', '&coop=1']]) {
    await mk('default', label, async () => {
      const X = await d.newPage(def, BASE + '/plain.html' + xq);
      const snap = await d.snapshot();
      const w = await d.ev(X, `(() => { const w = window.open('${BASE}/blank.html?z=1${zq}', 's5-tgt'); window.__z = w; return { ret: w === null ? 'null' : 'window', closed: w ? w.closed : null }; })()`, { gesture: true });
      const Z = await d.newSince(snap, 3000); await sleep(500);
      const r = { openReturn: w, popupAppeared: !!Z };
      if (Z) {
        r.zOpenerIsNull = await d.ev(Z, 'window.opener === null'); r.zName = await d.ev(Z, 'window.name');
        r.xHasZ_afterLoad = await d.ev(X, `(() => { try { return { closed: window.__z.closed, loc: window.__z.location.href } } catch (e) { return 'err:' + e.name } })()`);
        Object.assign(r, await lockAndBc(d, X, Z));
        const snap2 = await d.snapshot();
        await d.ev(X, `(() => { window.open('${BASE}/blank.html?again=1${zq}', 's5-tgt'); return 1; })()`, { gesture: true });
        const Z2 = await d.newSince(snap2, 2000); await sleep(500);
        r.reopenSameNameReusedZ = !Z2; if (Z2) await d.closePage(Z2);
        await d.closePage(Z);
      }
      await d.closePage(X); return r; });
  }
  await d.close();
}
writeFileSync(new URL('./out/exp2.json', import.meta.url), JSON.stringify(out, null, 1));
