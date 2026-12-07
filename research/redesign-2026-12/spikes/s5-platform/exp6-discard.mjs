// A23: what resource interventions can be automated in real Chrome headless.
import { CdpChrome, BASE, sleep } from './lib.mjs';
import { writeFileSync } from 'node:fs';
const d = await new CdpChrome().launch(); const ctx = { id: undefined };
const out = { version: d.version, variants: {} };
const deep = `const walk = (r, o = []) => { for (const e of r.querySelectorAll('*')) { o.push(e); if (e.shadowRoot) walk(e.shadowRoot, o); } return o; };`;
const log = (k, v) => { const { before, ...rest } = v; console.log(k, JSON.stringify(rest).slice(0, 1400)); };
// enable internal debugging pages in this temp profile
const U = { targetId: (await d.send('Target.createTarget', { url: 'chrome://chrome-urls/' })).targetId }; await sleep(2000);
await d.ev(U, `(() => { ${deep} walk(document).find(e => e.tagName === 'CR-BUTTON' && /Enable internal/.test(e.textContent)).click(); })()`, { gesture: true }); await sleep(1000); await d.closePage(U);
const D = { targetId: (await d.send('Target.createTarget', { url: 'chrome://discards/' })).targetId }; await sleep(3000);
const rowText = marker => d.ev(D, `(() => { ${deep} const dt = walk(document).find(e => e.tagName === 'DISCARDS-TAB'); return [...dt.shadowRoot.querySelectorAll('tbody tr')].map(r => r.innerText.replace(/\\s+/g,' ')).filter(t => t.includes(${JSON.stringify(marker)})); })()`);
const clickAction = (marker, label) => d.ev(D, `(() => { ${deep} const dt = walk(document).find(e => e.tagName === 'DISCARDS-TAB'); const row = [...dt.shadowRoot.querySelectorAll('tbody tr')].find(r => r.innerText.includes(${JSON.stringify(marker)})); if (!row) return 'no row'; const els = [...row.querySelectorAll('*')].filter(e => e.children.length === 0 && e.textContent.trim() === ${JSON.stringify(label)}); if (!els.length) return 'no action ' + row.innerText.replace(/\\s+/g,' '); els[0].click(); return 'clicked ' + els[0].tagName; })()`, { gesture: true });
async function variant(label, act) {
  const tag = label.replace(/\W+/g, '').slice(0, 12);
  const V = await d.newPage(ctx, `${BASE}/lockhold.html?role=V&tag=${tag}`); const W = await d.newPage(ctx, `${BASE}/lockhold.html?role=W&tag=${tag}`);
  await sleep(500); await d.send('Target.activateTarget', { targetId: D.targetId }); await sleep(2500);
  const r = { before: { V: await d.ev(V, 'window.__s'), W: await d.ev(W, 'window.__s'), vRow: await rowText('tag=' + tag + '').then(x => x.map(t => t.slice(0, 160))) } };
  const t0 = Date.now(); r.action = await act(tag, V, W); r.tClick = t0;
  let granted = null; for (let i = 0; i < 40; i++) { await sleep(250); try { const s = await d.ev(W, 'window.__s'); if (s.grantedAt) { granted = s.grantedAt; break; } } catch (e) { r.wError = String(e.message).slice(0, 80); break; } }
  r.wGrantedAfterMs = granted ? granted - t0 : null;
  await sleep(1200);
  r.rowAfter = (await rowText('tag=' + tag).catch(() => [])).map(t => t.slice(0, 200));
  r.targetsAfter = (await d.pageTargets()).filter(t => t.url.includes('tag=' + tag)).map(t => ({ url: t.url.split('?')[1], attached: t.attached }));
  r.vEvalAfter = await Promise.race([d.ev(V, 'JSON.stringify(window.__s)').catch(e => 'ERR ' + String(e.message).slice(0, 80)), sleep(3000).then(() => 'TIMEOUT 3s')]);
  // reactivate V
  await d.send('Target.activateTarget', { targetId: V.targetId }); await sleep(2500);
  r.vAfterReactivate = await Promise.race([d.ev(V, 'JSON.stringify({ wasDiscarded: document.wasDiscarded, s: window.__s, href: location.href })').catch(e => 'ERR ' + String(e.message).slice(0, 80)), sleep(3000).then(() => 'TIMEOUT 3s')]);
  out.variants[label] = r; log(label, r);
  await d.send('Target.activateTarget', { targetId: D.targetId }).catch(() => {}); await d.closePage(V); await d.closePage(W); await sleep(500);
}
await variant('CDP freeze (control, known)', async (tag, V) => { const sid = await d.attach(V.targetId); await d.send('Page.enable', {}, sid); await d.send('Page.setWebLifecycleState', { state: 'frozen' }, sid); return 'setWebLifecycleState frozen'; });
await variant('discards Urgent Discard', async tag => clickAction('role=V&tag=' + tag, '[Urgent Discard]'));
await variant('discards Proactive Discard', async tag => clickAction('role=V&tag=' + tag, '[Proactive Discard]'));
await variant('discards Freeze', async tag => clickAction('role=V&tag=' + tag, '[Freeze]'));
// Memory domain
await variant('Memory.simulatePressureNotification critical', async () => { const r = []; for (const lvl of ['moderate', 'critical']) { try { await d.send('Memory.simulatePressureNotification', { level: lvl }); r.push(lvl + ' ok'); } catch (e) { r.push(lvl + ' ' + e.message.slice(0, 80)); } } await sleep(4000); return r.join(', '); });
writeFileSync(new URL('./out/exp6.json', import.meta.url), JSON.stringify(out, null, 1));
await d.close();
