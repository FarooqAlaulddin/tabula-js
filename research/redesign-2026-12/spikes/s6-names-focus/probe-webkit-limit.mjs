// Binary-search the max accepted lock-name length per Playwright engine (headless).
import { makeDriver, BASE } from './lib.mjs';
for (const eng of ['webkit', 'firefox', 'chromium']) {
  const d = await makeDriver(eng); const ctx = await d.newContext('shared'); const A = await d.newPage(ctx, BASE + '/page.html?id=A');
  const ok = n => d.ev(A, `T.hold('x'.repeat(${n})).then(h=>h.release()).then(()=>true,()=>false)`);
  let lo = 1, hi = 2048; if (await ok(hi)) { console.log(eng, 'accepts 2048'); await d.close(); continue; }
  while (hi - lo > 1) { const m = (lo + hi) >> 1; (await ok(m)) ? lo = m : hi = m; }
  console.log(eng, 'max accepted length', lo, 'first rejected', hi); await d.close();
}
