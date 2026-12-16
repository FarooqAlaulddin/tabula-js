// A35 focus paths. Real Chrome headless over raw CDP only. One window, tabs A and B (B background).
import { CdpChrome, BASE, sleep } from './lib.mjs';
import { writeFileSync } from 'node:fs';
const REPS = +(process.env.REPS || 3);
const d = await new CdpChrome().launch(); const out = { version: d.version, ua: d.ua, args: d.args, rows: [] };
const ctx = { id: undefined };
const vis = async p => d.ev(p, 'T.vis()');
const win = async p => (await d.send('Browser.getWindowForTarget', { targetId: p.targetId })).windowId;
const A0 = await d.newPage(ctx, BASE + '/page.html?id=A0'); // keeps window alive
const reg = await d.ev(A0, 'T.regSW()'); out.swRegister = reg;
async function pair(features) {
  const A = await d.newPage(ctx, BASE + '/page.html?id=A'); await d.send('Target.activateTarget', { targetId: A.targetId }); await sleep(300);
  await d.ev(A, 'T.regSW()');
  await d.ev(A, `window.__next = () => { window.__w = window.open('${BASE}/page.html?id=B', '_blank'${features ? `, '${features}'` : ''}); }; 1`);
  const s = await d.snapshot(); await d.click(A, 60, 50); const B = await d.newSince(s, 4000);
  const afterOpen = B ? { A: await vis(A), B: await vis(B) } : null;
  if (B) { await sleep(500); await d.send('Target.activateTarget', { targetId: A.targetId }); await sleep(700); }
  return { A, B, afterOpen };
}
async function trial(label, features, act) {
  for (let rep = 1; rep <= REPS; rep++) {
    const { A, B, afterOpen } = await pair(features); if (!B) { out.rows.push({ label, rep, err: 'B not opened' }); await d.closePage(A); continue; }
    await sleep(5600); // let the opening click's transient activation expire
    const row = { label, rep, features: features || 'tab', sameWindow: (await win(A)) === (await win(B)), afterOpen };
    row.before = { A: await vis(A), B: await vis(B) };
    await act(A, B, row); await sleep(900);
    row.after = { A: await vis(A), B: await vis(B) };
    row.bFocused = row.after.B.vs === 'visible' && row.before.B.vs === 'hidden'; row.aHidden = row.after.A.vs === 'hidden';
    out.rows.push(row); console.log(label, rep, JSON.stringify({ before: [row.before.A.vs, row.before.B.vs], after: [row.after.A.vs, row.after.B.vs], r: row.ret }));
    await d.closePage(B); await d.closePage(A); await sleep(300);
  }
}
const setNext = (A, js) => d.ev(A, `window.__next = () => { ${js} }; 1`);
// (a) click + w.focus()
await trial('a: genuine click -> w.focus()', null, async (A, B, row) => { await setNext(A, `window.__ret = String(window.__w.focus());`); await d.click(A, 60, 50); await sleep(200); row.ret = await d.ev(A, 'window.__ret'); row.activeAtClick = true; });
// (b) no click
await trial('b: no click -> w.focus() (evaluate, no gesture)', null, async (A, B, row) => { row.activationBefore = await d.ev(A, 'navigator.userActivation.isActive'); row.ret = await d.ev(A, 'String(window.__w.focus())'); });
await trial('b2: no click -> w.focus() from setTimeout', null, async (A, B, row) => { row.activationBefore = await d.ev(A, 'navigator.userActivation.isActive'); await d.ev(A, 'setTimeout(()=>{window.__ret=String(window.__w.focus())},50);1'); await sleep(200); row.ret = await d.ev(A, 'window.__ret'); });
// (c) SW: click -> postMessage -> clients.focus
await trial('c: genuine click -> postMessage -> SW WindowClient.focus()', null, async (A, B, row) => { await d.ev(A, 'window.__swRes=null;1'); await setNext(A, `navigator.serviceWorker.controller.postMessage({target:'B'});`); await d.click(A, 60, 50); await sleep(600); row.swRes = await d.ev(A, 'window.__swRes'); row.ret = JSON.stringify(row.swRes); });
await trial('c2: no click -> postMessage -> SW WindowClient.focus()', null, async (A, B, row) => { await d.ev(A, 'window.__swRes=null;1'); row.activationBefore = await d.ev(A, 'navigator.userActivation.isActive'); await d.ev(A, `navigator.serviceWorker.controller.postMessage({target:'B'});1`); await sleep(600); row.swRes = await d.ev(A, 'window.__swRes'); row.ret = JSON.stringify(row.swRes); });
// extras: B as popup window (separate window)
await trial('x1: popup window B, genuine click -> w.focus()', 'popup,width=400,height=300', async (A, B, row) => { await setNext(A, `window.__ret = String(window.__w.focus());`); await d.click(A, 60, 50); await sleep(200); row.ret = await d.ev(A, 'window.__ret'); });
// control: CDP activateTarget flips visibility (validates the measurement)
{ const { A, B } = await pair(null); const r = { label: 'control: Target.activateTarget(B)', before: { A: await vis(A), B: await vis(B) } }; await d.send('Target.activateTarget', { targetId: B.targetId }); await sleep(600); r.after = { A: await vis(A), B: await vis(B) }; out.rows.push(r); console.log('control', JSON.stringify(r)); await d.closePage(B); await d.closePage(A); }
await d.close();
writeFileSync(new URL('./out/exp-focus.json', import.meta.url), JSON.stringify(out, null, 1));
