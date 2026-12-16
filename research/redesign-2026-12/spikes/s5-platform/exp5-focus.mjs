// A30 (focus half): cross-tab window.focus() via BroadcastChannel, real Chrome --headless=new over raw CDP.
import { CdpChrome, BASE, sleep } from './lib.mjs';
import { writeFileSync } from 'node:fs';
const d = await new CdpChrome().launch(); const out = { version: d.version, ua: d.ua, variants: {} };
const ctx = { id: undefined };
const st = async p => d.ev(p, 'window.__st()');
const win = async p => (await d.send('Browser.getWindowForTarget', { targetId: p.targetId })).windowId;
async function run(label, mkPair) {
  const { A, B, extra } = await mkPair(); await sleep(500); await d.send('Target.activateTarget', { targetId: A.targetId }); await sleep(600);
  const r = { windowA: await win(A), windowB: await win(B), before: { A: await st(A), B: await st(B) } };
  await d.ev(A, `window.__bc.postMessage({ type: 'focus-req', to: 'B' })`); await sleep(700);
  r.afterFocusReq = { A: await st(A), B: await st(B) }; r.bLog = await d.ev(B, 'window.__log');
  await d.send('Target.activateTarget', { targetId: B.targetId }); await sleep(500);
  r.afterActivateTargetB_control = { A: await st(A), B: await st(B) };
  await d.send('Target.activateTarget', { targetId: A.targetId }); await sleep(500);
  r.afterActivateTargetA_control = { A: await st(A), B: await st(B) };
  out.variants[label] = r; console.log(label, JSON.stringify(r));
  await d.closePage(B); await d.closePage(A); if (extra) await d.closePage(extra);
}
await run('V1 independent tabs, same window', async () => ({ A: await d.newPage(ctx, BASE + '/focus.html?role=A'), B: await d.newPage(ctx, BASE + '/focus.html?role=B') }));
await run('V2 independent, separate windows', async () => ({ A: await d.newPage(ctx, BASE + '/focus.html?role=A', { newWindow: true }), B: await d.newPage(ctx, BASE + '/focus.html?role=B', { newWindow: true }) }));
await run('V3 B opened by A via window.open (_blank, tab)', async () => { const A = await d.newPage(ctx, BASE + '/focus.html?role=A'); const s = await d.snapshot(); await d.ev(A, `window.__w = window.open('${BASE}/focus.html?role=B', '_blank'); 1`, { gesture: true }); const B = await d.newSince(s, 3000); return { A, B }; });
await run('V4 B opened by A via window.open (popup features, own window)', async () => { const A = await d.newPage(ctx, BASE + '/focus.html?role=A'); const s = await d.snapshot(); await d.ev(A, `window.__w = window.open('${BASE}/focus.html?role=B', 'bwin', 'popup,width=400,height=300'); 1`, { gesture: true }); const B = await d.newSince(s, 3000); return { A, B }; });
// V5: A opened by B (B is opener), request goes A -> opener B
await d.close();
writeFileSync(new URL('./out/exp5.json', import.meta.url), JSON.stringify(out, null, 1));
