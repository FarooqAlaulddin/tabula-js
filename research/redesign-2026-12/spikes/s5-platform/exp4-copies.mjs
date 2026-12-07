// A25: two bundled copies in one document + iframe realm.
import { makeDriver, ENGINES, BASE, sleep } from './lib.mjs';
import { writeFileSync } from 'node:fs';
const out = {};
for (const name of ENGINES) {
  const d = await makeDriver(name); const ctx = await d.newContext('default'); const p = await d.newPage(ctx, BASE + '/two.html'); await sleep(1200);
  const r = await d.ev(p, `(async () => {
    const sym = Symbol.for('tabula.registry'); const f = document.getElementById('f').contentWindow;
    const top = { copies: window.__copies, regSize: window[sym].size, ns: [...window[sym].keys()] };
    const inner = { copies: f.__copies, regSize: f[sym] && f[sym].size, sameMapObject: f[sym] === window[sym], sameSymbolAcrossRealms: f.Symbol.for('tabula.registry') === sym, innerGlobalThisIsParent: f === window, seesParentRegistryViaOwnGlobalThis: f[sym] === window[sym] };
    const s = await navigator.locks.query();
    const docLocks = s.held.filter(h => h.name.startsWith('tabula:doc:'));
    return { top, inner, docLocks, parentDocId: window[sym].get('app').docId, innerDocId: f[sym] && f[sym].get('app').docId, distinctClientIds: new Set(docLocks.map(h => h.clientId)).size, locksFromIframeRealm: await f.navigator.locks.query().then(s2 => s2.held.filter(h => h.name.startsWith('tabula:doc:')).length) };
  })()`);
  out[name] = { version: d.version, ...r }; console.log(name, JSON.stringify(out[name])); await d.close();
}
writeFileSync(new URL('./out/exp4.json', import.meta.url), JSON.stringify(out, null, 1));
