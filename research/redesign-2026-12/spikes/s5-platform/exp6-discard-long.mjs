// A23 part 2: urgent/proactive discard of a hidden lock-holding tab in real Chrome headless, after a dwell so "recently visible" expires.
// usage: node exp6-discard-long.mjs [dwellSeconds=400]
import { CdpChrome, BASE, sleep } from './lib.mjs';
import { writeFileSync } from 'node:fs';
const dwell = Number(process.argv[2] || 400);
const d = await new CdpChrome().launch(); const ctx = { id: undefined }; const out = { version: d.version, dwellSeconds: dwell };
const deep = `const walk = (r, o = []) => { for (const e of r.querySelectorAll('*')) { o.push(e); if (e.shadowRoot) walk(e.shadowRoot, o); } return o; };`;
const urlOf = {}; const cur = async k => { const t = (await d.pageTargets()).find(t => t.url.includes(urlOf[k])); return t ? { targetId: t.targetId } : null; };
const detach = async pg => { const sid = d.sess.get(pg.targetId); if (sid) { try { await d.send('Target.detachFromTarget', { sessionId: sid }); } catch {} d.sess.delete(pg.targetId); } };
try {
  const U = { targetId: (await d.send('Target.createTarget', { url: 'chrome://chrome-urls/' })).targetId }; await sleep(2000);
  await d.ev(U, `(() => { ${deep} walk(document).find(e => e.tagName === 'CR-BUTTON' && /Enable internal/.test(e.textContent)).click(); })()`, { gesture: true }); await sleep(1000); await d.closePage(U);
  const pages = {};
  for (const [k, role, tag] of [['V1', 'V', 'urg'], ['W1', 'W', 'urg'], ['V2', 'V', 'pro'], ['W2', 'W', 'pro'], ['V3', 'X', 'ctl']]) { urlOf[k] = `role=${role}&tag=${tag}`; pages[k] = await d.newPage(ctx, `${BASE}/lockhold.html?role=${role}&tag=${tag}`); }
  const D = { targetId: (await d.send('Target.createTarget', { url: 'chrome://discards/' })).targetId };
  await sleep(3000); await d.send('Target.activateTarget', { targetId: D.targetId });
  for (const k in pages) await detach(pages[k]);
  const rows = (tag) => d.ev(D, `(() => { ${deep} const dt = walk(document).find(e => e.tagName === 'DISCARDS-TAB'); return [...dt.shadowRoot.querySelectorAll('tbody tr')].filter(r => r.innerText.includes('tag=${tag}')).map(r => ({ txt: r.innerText.replace(/\\s+/g,' ').slice(0,170), tips: [...r.querySelectorAll('.tooltip')].map(t => t.textContent.trim()) })); })()`);
  const click = (rowMarker, label) => d.ev(D, `(() => { ${deep} const dt = walk(document).find(e => e.tagName === 'DISCARDS-TAB'); const row = [...dt.shadowRoot.querySelectorAll('tbody tr')].find(r => r.innerText.includes(${JSON.stringify(rowMarker)})); const el = [...row.querySelectorAll('[is=action-link]')].find(e => e.textContent.trim() === ${JSON.stringify(label)}); el.click(); return 'clicked ' + ${JSON.stringify(label)}; })()`, { gesture: true });
  out.t0reasons = { urg: await rows('urg'), ctl: await rows('ctl') }; console.log('t0 reasons', JSON.stringify(out.t0reasons).slice(0, 900));
  await sleep(dwell * 1000);
  out.reasonsAfterDwell = { urg: await rows('urg'), pro: await rows('pro'), ctl: await rows('ctl') }; console.log('after dwell', JSON.stringify(out.reasonsAfterDwell).slice(0, 1500));
  async function attempt(label, vk, wk, rowMarker, action) {
    const r = { label }; const t0 = Date.now(); r.action = await click(rowMarker, action); r.tClick = t0; r.rowRightAfterClick = (await rows(rowMarker.split('&tag=')[1])).map(x => x.txt.slice(0, 120));
    let granted = null, vs = null;
    for (let i = 0; i < 80; i++) { await sleep(250); if (wk) { try { const s = await d.ev((await cur(wk)) || pages[wk], 'window.__s'); if (s.grantedAt) { granted = s.grantedAt; break; } } catch (e) { r.wErr = e.message.slice(0, 80); break; } } }
    if (wk) { try { r.wFinal = await d.ev((await cur(wk)) || pages[wk], 'JSON.stringify(window.__s)'); } catch (e) { r.wFinal = 'ERR ' + e.message.slice(0, 80); } await detach(pages[wk]); }
    { const Q = await d.newPage(ctx, BASE + '/plain.html?q=1'); r.lockQueryAfter = await d.ev(Q, `navigator.locks.query().then(s => JSON.stringify({ held: s.held.filter(h => h.name.startsWith('s5-victim-' + ${JSON.stringify(rowMarker.split('&tag=')[1])})).length, pending: s.pending.filter(h => h.name.startsWith('s5-victim-' + ${JSON.stringify(rowMarker.split('&tag=')[1])})).length }))`); await d.closePage(Q); await d.send('Target.activateTarget', { targetId: D.targetId }); }
    r.wGrantedAfterMs = granted ? granted - t0 : null; await sleep(1500);
    r.rowAfter = (await rows(rowMarker.split('&tag=')[1])).map(x => x.txt);
    r.targetsAfter = (await d.pageTargets()).filter(t => t.url.includes('tag=' + rowMarker.split('&tag=')[1])).map(t => t.url.split('?')[1]);
    const vNow = await cur(vk); r.vTargetIdChanged = vNow ? vNow.targetId !== pages[vk].targetId : 'target gone'; if (vNow) pages[vk] = vNow;
    r.vEvalWhileHidden = await Promise.race([d.ev(pages[vk], 'JSON.stringify(window.__s)').catch(e => 'ERR ' + e.message.slice(0, 80)), sleep(3000).then(() => 'TIMEOUT')]); await detach(pages[vk]);
    try { await d.send('Target.activateTarget', { targetId: pages[vk].targetId }); } catch (e) { r.activateErr = e.message.slice(0, 80); } await sleep(3000); { const v2 = await cur(vk); if (v2) pages[vk] = v2; }
    r.vAfterReactivate = await Promise.race([d.ev(pages[vk], 'JSON.stringify({ wasDiscarded: document.wasDiscarded, s: window.__s })').catch(e => 'ERR ' + e.message.slice(0, 80)), sleep(3000).then(() => 'TIMEOUT')]); await detach(pages[vk]);
    await d.send('Target.activateTarget', { targetId: D.targetId }); out[label] = r; console.log(label, JSON.stringify(r).slice(0, 1600));
  }
  await attempt('urgent', 'V1', 'W1', 'role=V&tag=urg', '[Urgent Discard]');
  await attempt('proactive', 'V2', 'W2', 'role=V&tag=pro', '[Proactive Discard]');
  await attempt('urgent-control-no-lock', 'V3', null, 'role=X&tag=ctl', '[Urgent Discard]');
} catch (e) { console.log('ERR', e.stack.split('\n').slice(0,4).join(' / '), 'targets:', JSON.stringify((await d.pageTargets().catch(()=>[])).map(t=>t.url.slice(0,70)))); out.error = e.message; }
writeFileSync(new URL('./out/exp6-long.json', import.meta.url), JSON.stringify(out, null, 1));
await d.close();
