import { makeDriver, BASE } from './lib.mjs';
for (const eng of ['chromium', 'real-chrome', 'firefox', 'webkit']) {
  const d = await makeDriver(eng); const ctx = await d.newContext('shared'); const A = await d.newPage(ctx, BASE + '/page.html?id=A');
  console.log(eng, await d.ev(A, `(async()=>{const h=await T.hold('r:a\\ud800b');const s=await navigator.locks.query();const r=s.held.map(l=>[...l.name].map(c=>c.codePointAt(0).toString(16)).join(' '));await h.release();return JSON.stringify(r)})()`)); await d.close();
}
