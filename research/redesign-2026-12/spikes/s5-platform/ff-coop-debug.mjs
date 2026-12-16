import { makeDriver, BASE, sleep } from './lib.mjs';
const d = await makeDriver('firefox'); const c = await d.newContext('default');
for (let i = 0; i < 3; i++) {
  const t = Date.now();
  try { const X = await d.newPage(c, BASE + '/plain.html?coop=1'); console.log('goto ok', Date.now() - t);
    const snap = await d.snapshot();
    await d.ev(X, `window.__z = window.open('${BASE}/blank.html?z=1', 's5-tgt'); 1`); const Z = await d.newSince(snap, 3000); console.log('popup', !!Z, Z && await d.ev(Z, 'window.opener === null'));
    if (Z) await d.closePage(Z); await d.closePage(X);
  } catch (e) { console.log('fail', i, String(e.message).slice(0, 80)); }
}
await d.close();
