// usage: node run.mjs [x1a|x1a-discards|x1b|x1b-control|x2|all] [trials]
import { writeFileSync } from 'node:fs';
import { start, BASE } from './server.mjs';
import { Chrome, sleep } from './lib.mjs';
const which = process.argv[2] || 'all', N = Number(process.argv[3] || 0);
const srv = await start(); const chrome = await new Chrome().launch();
const out = { version: chrome.version, args: chrome.args, t: new Date().toISOString() };
const ev = (L, e) => L.find(x => x.ev === e);
const url = (role, P, extra = '') => `${BASE}/p.html?role=${role}&p=${P}${extra}`;
const save = (name, d) => writeFileSync(new URL(`./out/${name}.json`, import.meta.url), JSON.stringify({ ...out, ...d }, null, 1));
process.on('SIGINT', async () => { await chrome.close(); srv.close(); process.exit(1); });

async function x1a(i, mode) {
  const P = `x1a${mode}${i}-`; const pages = [];
  const r = { trial: i, mode };
  try {
    const A = await chrome.newPage(url('hold', P)); pages.push(A); await chrome.waitFor(A, l => ev(l.L, 'held'));
    const B = await chrome.newPage(url('wait', P)); pages.push(B); await chrome.waitFor(B, l => ev(l.L, 'requested')); await sleep(300);
    let C; if (mode === 'discards') { C = chrome.D; await chrome.activate(C); } else { C = await chrome.newPage(`${BASE}/p.html?role=idle&p=${P}`); pages.push(C); await chrome.activate(C); }
    await sleep(500);
    r.visA = await chrome.ev(A, 'document.visibilityState'); r.visB = await chrome.ev(B, 'document.visibilityState');
    const preTicks = (await chrome.logs(A)).T.length; await sleep(300); r.ticksRunningBefore = (await chrome.logs(A)).T.length - preTicks;
    if (mode === 'cdp') { r.tSend = Date.now(); await chrome.freezeCdp(A); }
    else { await chrome.detach(A.targetId); await chrome.detach(B.targetId); r.row = (await chrome.rowText(`role=hold&p=${P}`)).map(t => t.slice(0, 160)); r.tSend = Date.now(); r.click = await chrome.clickAction(`role=hold&p=${P}`, '[Freeze]'); }
    await sleep(3000);
    r.tResumeSend = Date.now();
    if (mode === 'cdp') await chrome.resumeCdp(A); else await chrome.activate(A);
    await sleep(800);
    if (mode === 'discards') r.rowAfter = (await chrome.rowText(`role=hold&p=${P}`).catch(() => [])).map(t => t.slice(0, 200));
    const la = await chrome.logs(A), lb = await chrome.logs(B);
    const fr = ev(la.L, 'freeze'), rs = ev(la.L, 'resume'), bg = ev(lb.L, 'granted'), bn = ev(lb.L, 'nudge');
    r.A = la.L; r.B = lb.L;
    r.freezeFired = !!fr; r.resumeFired = !!rs;
    r.ticksBetween = fr && rs ? la.T.filter(t => t > fr.t && t < rs.t).length : null;
    r.ticksTotal = la.T.length;
    r.freezeDurMs = fr && rs ? rs.t - fr.t : null;
    r.precondition = !!fr && !!rs && r.ticksBetween === 0 && r.freezeDurMs >= 3000 && r.visA === 'hidden';
    r.bGrantedBeforeResume = bg && rs ? bg.t < rs.t : null;
    r.bGrantLatencyMs = bg && fr ? bg.t - fr.t : null; r.bGrantAfterResumeMs = bg && rs ? bg.t - rs.t : null;
    r.bNudgeBeforeResume = bn && rs ? bn.t < rs.t : null; r.bNudgeAfterFreezeMs = bn && fr ? bn.t - fr.t : null; r.bNudgeAfterResumeMs = bn && rs ? bn.t - rs.t : null;
    r.aResolved = ev(la.L, 'resolved-in-freeze')?.t - (fr?.t || 0); r.aRequestThen = ev(la.L, 'request-then') ? ev(la.L, 'request-then').t - (fr?.t || 0) : null; r.aCbEnd = ev(la.L, 'cb-end') ? ev(la.L, 'cb-end').t - (fr?.t || 0) : null;
  } catch (e) { r.error = String(e.message || e).slice(0, 200); }
  for (const p of pages) await chrome.closePage(p); await sleep(300);
  return r;
}

async function x1b(i, ctl) {
  const P = `x1b${ctl ? 'c' : ''}${i}-`; const pages = []; const r = { trial: i, control: ctl };
  try {
    const A = await chrome.newPage(url('bfA', P, ctl ? '&ctl=1' : '')); pages.push(A); await chrome.waitFor(A, l => l.L.filter(e => e.ev === 'held').length === 3);
    const B = await chrome.newPage(url('bfB', P)); pages.push(B); await chrome.waitFor(B, l => ev(l.L, 'requested'));
    await chrome.activate(A); await sleep(300);
    r.bGrantedBeforeNav = !!ev((await chrome.logs(B)).L, 'granted');
    const sidA = await chrome.attach(A.targetId); await chrome.send('Page.enable', {}, sidA);
    r.tNav = Date.now(); await chrome.send('Page.navigate', { url: `${BASE}/away.html` }, sidA);
    let bg = null; for (let k = 0; k < 60; k++) { await sleep(50); const l = (await chrome.logs(B)).L; bg = ev(l, 'granted'); if (bg) break; }
    r.bGrantLatencyMs = bg ? bg.t - r.tNav : null; if (!bg) await sleep(0);
    await sleep(500);
    r.bGrantedWithin3s = !!bg;
    // wait remaining so control gets a full 3s observation
    const waited = Date.now() - r.tNav; if (waited < 3000) await sleep(3000 - waited);
    r.bGrantedAfter3s = !!ev((await chrome.logs(B)).L, 'granted');
    const h = await chrome.send('Page.getNavigationHistory', {}, sidA);
    r.tBack = Date.now(); await chrome.send('Page.navigateToHistoryEntry', { entryId: h.entries[h.currentIndex - 1].id }, sidA);
    await sleep(1500);
    const la = (await chrome.logs(A)); r.A = la.L;
    const ps = la.L.filter(e => e.ev === 'pageshow'); r.pageshows = ps.map(p => p.persisted); r.persisted = ps.length ? ps[ps.length - 1].persisted : null;
    r.pagehide = la.L.filter(e => e.ev === 'pagehide').map(p => p.persisted);
    r.loads = la.L.filter(e => e.ev === 'load').length;
    r.notRestoredReasons = await chrome.ev(A, `JSON.stringify(performance.getEntriesByType('navigation')[0].notRestoredReasons ?? null)`);
    r.aHeldAfterBack = la.L.filter(e => e.ev === 'held').length; r.aReleased = la.L.filter(e => e.ev === 'released').length;
    r.bFinal = (await chrome.logs(B)).L;
  } catch (e) { r.error = String(e.message || e).slice(0, 200); }
  for (const p of pages) await chrome.closePage(p); await sleep(300);
  return r;
}

async function x2(i) {
  const P = `x2-${i}-`; const pages = []; const r = { trial: i };
  try {
    const B = await chrome.newPage(url('x2b', P)); pages.push(B); await chrome.waitFor(B, l => ev(l.L, 'held'));
    const A = await chrome.newPage(url('x2w', P, '&me=A')); pages.push(A); const C = await chrome.newPage(url('x2w', P, '&me=C')); pages.push(C);
    await chrome.waitFor(A, l => ev(l.L, 'self-held') && ev(l.L, 'watch-requested')); await chrome.waitFor(C, l => ev(l.L, 'self-held') && ev(l.L, 'watch-requested'));
    const D = await chrome.newPage(url('x2d', P)); pages.push(D); await chrome.activate(D); await sleep(500);
    r.vis = { A: await chrome.ev(A, 'document.visibilityState'), B: await chrome.ev(B, 'document.visibilityState'), C: await chrome.ev(C, 'document.visibilityState') };
    r.snapBefore = await chrome.ev(D, 'window.snap()');
    await sleep(300);
    r.tFreeze = Date.now(); await chrome.freezeCdp(A); await sleep(1000);
    r.tClose = Date.now(); await chrome.closePage(B); r.tCloseDone = Date.now();
    const lc0 = await chrome.waitFor(C, l => ev(l.L, 'watch-granted'), 3000).catch(() => null);
    r.cGrantMs = lc0 ? ev(lc0.L, 'watch-granted').t - r.tClose : null;
    await sleep(300);
    r.snapDuring = await chrome.ev(D, 'window.snap()');
    r.tNudge = Date.now(); r.tNudgeEnd = await chrome.ev(D, 'window.nudge(10, 20)');
    await sleep(Math.max(0, r.tFreeze + 5000 - Date.now()));
    r.tResume = Date.now(); await chrome.resumeCdp(A); await sleep(1000);
    const la = await chrome.logs(A), lc = await chrome.logs(C);
    const fr = ev(la.L, 'freeze'), rs = ev(la.L, 'resume'), wg = ev(la.L, 'watch-granted');
    r.A = la.L; r.C = lc.L.filter(e => ['nudge', 'watch-granted'].includes(e.ev));
    r.freezeFired = !!fr; r.resumeFired = !!rs; r.ticksBetween = fr && rs ? la.T.filter(t => t > fr.t && t < rs.t).length : null;
    r.freezeDurMs = fr && rs ? rs.t - fr.t : null;
    r.precondition = !!fr && !!rs && r.ticksBetween === 0 && r.freezeDurMs >= 5000 && r.vis.A === 'hidden';
    r.aWatchGrantAfterResumeMs = wg && rs ? wg.t - rs.t : null; r.aWatchGrantAfterCloseMs = wg ? wg.t - r.tClose : null;
    const ns = la.L.filter(e => e.ev === 'nudge'); r.aNudgeSeq = ns.map(n => n.seq); r.aNudgeAfterResumeMs = ns.map(n => rs ? n.t - rs.t : null);
    r.aNudgesBeforeResume = rs ? ns.filter(n => n.t < rs.t).length : null;
    r.aInOrder = ns.length === 10 && ns.every((n, k) => n.seq === k + 1);
    r.cNudges = lc.L.filter(e => e.ev === 'nudge').length;
  } catch (e) { r.error = String(e.message || e).slice(0, 200); }
  for (const p of pages) await chrome.closePage(p); await sleep(300);
  return r;
}

try {
  const run = async (name, n, fn) => { const rows = []; for (let i = 1; i <= n; i++) { const r = await fn(i); rows.push(r); console.log(name, i, r.error || JSON.stringify({ pre: r.precondition, persisted: r.persisted, bg: r.bGrantLatencyMs, bBefore: r.bGrantedBeforeResume, cg: r.cGrantMs, ticks: r.ticksBetween })); } save(name, { rows }); };
  if (which === 'x1a' || which === 'all') await run('x1a-cdp', N || 20, i => x1a(i, 'cdp'));
  if (which === 'x1b' || which === 'all') { await run('x1b', N || 20, i => x1b(i, false)); await run('x1b-control', N ? Math.min(N, 3) : 3, i => x1b(i, true)); }
  if (which === 'x2' || which === 'all') await run('x2', N || 20, x2);
  if (which === 'x1a-discards' || which === 'all') { await chrome.setupDiscards(); await run('x1a-discards', N || 5, i => x1a(i, 'discards')); }
} catch (e) { console.error('FATAL', e); }
await chrome.close(); srv.close();
