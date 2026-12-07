// A26: window.open after awaits inside a genuine click.
import { makeDriver, ENGINES, BASE, sleep } from './lib.mjs';
import { writeFileSync } from 'node:fs';
const modes = { a: 'sync', b: 'await Promise.resolve()', c: 'await locks.query()', d: '1.5 s timer', e: '6 s timer', f: 'await locks.request ifAvailable' };
const REPS = 3; const out = {};
for (const name of ENGINES) {
  const d = await makeDriver(name); const ctx = await d.newContext('default'); const o = out[name] = { version: d.version, baseline: {}, rows: {} };
  const home = await d.newPage(ctx, BASE + '/plain.html');
  // baseline: window.open with NO gesture (page.evaluate / Runtime.evaluate without userGesture)
  const snap = await d.snapshot();
  o.baseline.noGesture = await d.ev(home, `(() => { const w = window.open('/blank.html?nogesture', '_blank'); return w === null ? 'null' : 'window'; })()`);
  await sleep(500); const ex = await d.newSince(snap, 1500); o.baseline.noGesturePopupPageAppeared = !!ex; if (ex) await d.closePage(ex);
  if (name === 'real-chrome') { const s2 = await d.snapshot(); o.baseline.evalWithUserGesture = await d.ev(home, `(() => { const w = window.open('/blank.html?ug', '_blank'); return w === null ? 'null' : 'window'; })()`, { gesture: true }); const e2 = await d.newSince(s2, 1500); if (e2) await d.closePage(e2); }
  o.baseline.relaxed = o.baseline.noGesture === 'window' ? 'YES (no-gesture open succeeded: blocking relaxed/unreliable)' : 'no (no-gesture open blocked)';
  for (const m of Object.keys(modes)) {
    o.rows[m] = [];
    for (let r = 0; r < REPS; r++) {
      const snap = await d.snapshot(); const pg = await d.newPage(ctx, BASE + `/click.html?mode=${m}`); const snap2 = await d.snapshot();
      await sleep(200); await d.click(pg, 120, 60);
      await sleep(m === 'e' ? 7500 : m === 'd' ? 2500 : 1000);
      const res = await d.ev(pg, 'window.__res');
      const pop = await d.newSince(snap2, 800); o.rows[m].push({ ...res, popupPageAppeared: !!pop });
      if (pop) await d.closePage(pop); await d.closePage(pg);
    }
  }
  console.log(name, JSON.stringify(o.baseline)); for (const m in o.rows) console.log(' ', m, modes[m].padEnd(34), o.rows[m].map(x => x && `${x.popup}${x.popupPageAppeared ? '+page' : ''}(act@open=${x.activeAtOpen},${x.delayMs}ms)`).join('  '));
  await d.close();
}
writeFileSync(new URL('./out/exp1.json', import.meta.url), JSON.stringify(out, null, 1));
