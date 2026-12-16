// Usage: node run.mjs [x1,x1b,x1c,iso,x2,x3,x4] ; env S8_TRIALS overrides trial counts for a smoke run.
import { writeFileSync, mkdirSync } from 'node:fs';
import { Firefox, sleep } from './lib.mjs';
import { start, BASE } from './server.mjs';
const OUT = new URL('./out/', import.meta.url).pathname; mkdirSync(OUT, { recursive: true });
const only = (process.argv[2] || 'x1,x1b,x1c,iso,x2,x3,x4').split(',');
const N = k => process.env.S8_TRIALS ? Number(process.env.S8_TRIALS) : k;
const SUF = process.env.S8_BLOCKER === '1' ? '-blockeron' : '-default';
const save = (name, obj) => writeFileSync(OUT + name + SUF + '.json', JSON.stringify({ config: SUF.slice(1), ...obj }, null, 1));
const LOGS = 'window.__L';
const events = (L, ev) => L.filter(e => e.ev === ev);

// ---------- X1 / X1b / X1c : bfcache with 3 locks + BroadcastChannel ----------
async function bfTrial(ff, mode, i) {
  const P = `${mode}${i}${Math.random().toString(36).slice(2, 6)}`;
  const rel = mode === 'x1b' ? 'none' : 'pagehide';
  const rec = { mode, i, P, rel, preRelease: mode === 'x1c' };
  const A = await ff.newTab(`${BASE}/a.html?p=${P}&feat=locks,bc&rel=${rel}`);
  let B;
  try {
    await ff.activate(A);
    await ff.waitFor(A, `${LOGS}.filter(e=>e.ev==='held').length===3`);
    B = await ff.newTab(`${BASE}/b.html?p=${P}`);
    await ff.waitFor(B, `${LOGS}.some(e=>e.ev==='requested')`);
    await ff.waitFor(A, `window.snap().then(s=>s.pending.some(x=>x.name==='leader'))`);
    await ff.activate(A); await sleep(100);
    rec.aSnapBefore = await ff.ev(A, 'window.snap()'); rec.bSnapBefore = await ff.ev(B, 'window.snap()');
    rec.aVisBefore = await ff.ev(A, 'document.visibilityState'); rec.bVisBefore = await ff.ev(B, 'document.visibilityState');
    rec.docIdBefore = await ff.ev(A, 'window.__docId');
    if (mode === 'x1c') { await ff.ev(A, 'window.releaseAll("harness-pre-nav")'); await ff.waitFor(A, `${LOGS}.filter(e=>e.ev==='released').length===3`); await sleep(100); }
    rec.tNav = Date.now(); await ff.nav(A, `${BASE}/away.html`); rec.tNavDone = Date.now();
    rec.bSnapDuring = []; const wait = mode === 'x1b' ? 3000 : 700; const t0 = Date.now();
    while (Date.now() - t0 < wait) { await sleep(mode === 'x1b' ? 1000 : 350); try { rec.bSnapDuring.push(await ff.ev(B, 'window.snap()')); } catch (e) { rec.bSnapDuring.push({ err: String(e) }); } }
    rec.bLogDuring = await ff.ev(B, LOGS);
    rec.tBack = Date.now(); await ff.back(A);
    await ff.waitFor(A, `${LOGS}.filter(e=>e.ev==='pageshow').length>=2`, 5000).catch(e => { rec.backErr = String(e); });
    await sleep(700);
    rec.aLog = await ff.ev(A, LOGS); rec.aSnapAfter = await ff.ev(A, 'window.snap()'); rec.bSnapAfter = await ff.ev(B, 'window.snap()'); rec.bLogAfter = await ff.ev(B, LOGS);
    rec.docIdAfter = await ff.ev(A, 'window.__docId');
    const ps = events(rec.aLog, 'pageshow'), ph = events(rec.aLog, 'pagehide');
    rec.pagehidePersisted = ph.length ? ph[0].persisted : null; rec.lastPageshowPersisted = ps.length ? ps[ps.length - 1].persisted : null;
    rec.loadCount = events(rec.aLog, 'load').length; rec.sameDocument = rec.docIdBefore === rec.docIdAfter;
    rec.cached = rec.lastPageshowPersisted === true && rec.sameDocument && rec.loadCount === 1;
    const g = events(rec.bLogAfter, 'granted')[0]; rec.bGranted = !!g; rec.bGrantedAt = g ? g.t : null;
    rec.pagehideT = ph.length ? ph[0].t : null; rec.grantMsAfterPagehide = g && ph.length ? g.t - ph[0].t : null;
    rec.grantMsAfterNavStart = g ? g.t - rec.tNav : null;
    rec.bGrantedBeforeBack = g ? g.t < rec.tBack : false;
    // X5 clientId
    const cA0 = (rec.aSnapBefore.held.find(x => x.name.startsWith('t:')) || {}).clientId, cB0 = (rec.bSnapBefore.pending[0] || {}).clientId;
    const cA1 = ((rec.aSnapAfter.held.find(x => x.name.startsWith('t:')) || rec.aSnapAfter.pending[0]) || {}).clientId;
    rec.clientId = { aBefore: cA0, aAfter: cA1, bBefore: cB0, aSameAcrossNav: cA0 && cA1 ? cA0 === cA1 : null, aDiffersFromB: cA0 && cB0 ? cA0 !== cB0 : null };
  } catch (e) { rec.error = String(e.stack || e); }
  finally { if (B) await ff.close(B); await ff.close(A); }
  return rec;
}
async function runBf(mode, n) {
  const srv = await start(), ff = new Firefox(); CUR = ff; const res = { engine: null, trials: [] };
  try { await ff.launch(); res.engine = ff.name + ' ' + ff.version; for (let i = 0; i < n; i++) res.trials.push(await bfTrial(ff, mode, i)); }
  finally { await ff.shutdown(); srv.close(); }
  save(mode, res); return res;
}

// ---------- isolation: which feature blocks bfcache ----------
async function runIso() {
  const srv = await start(), ff = new Firefox(); CUR = ff; const res = { engine: null, trials: [] };
  try {
    await ff.launch(); res.engine = ff.name + ' ' + ff.version;
    const H = await ff.newTab(`${BASE}/b.html?p=iso`); // holds the leader so 'pend' can really pend
    await ff.waitFor(H, `${LOGS}.some(e=>e.ev==='granted')`);
    const variants = [['no features', 'feat=none'], ['3 held locks only', 'feat=locks'], ['open BroadcastChannel only', 'feat=bc'], ['1 pending lock request only', 'feat=pend'], ['locks+bc, release on beforeunload', 'feat=locks,bc&rel=beforeunload'], ['locks+bc, release on pagehide', 'feat=locks,bc&rel=pagehide'], ['locks+bc, release on visibility hidden', 'feat=locks,bc&rel=visibility'], ['locks+bc, no release', 'feat=locks,bc']];
    for (const [label, qs] of variants) for (let i = 0; i < N(5); i++) {
      const A = await ff.newTab(`${BASE}/a.html?p=iso&${qs}`); const rec = { label, i };
      try {
        await ff.activate(A); await sleep(250); await ff.nav(A, `${BASE}/away.html`); await sleep(400); await ff.back(A);
        await ff.waitFor(A, `${LOGS}.filter(e=>e.ev==='pageshow').length>=2`, 5000).catch(e => { rec.backErr = String(e); }); await sleep(300);
        const L = await ff.ev(A, LOGS); const ps = events(L, 'pageshow'); rec.persisted = ps.length ? ps[ps.length - 1].persisted : null; rec.loads = events(L, 'load').length; rec.cached = rec.persisted === true && rec.loads === 1;
      } catch (e) { rec.error = String(e); } finally { await ff.close(A); }
      res.trials.push(rec);
    }
  } finally { await ff.shutdown(); srv.close(); }
  save('iso', res); return res;
}

// ---------- X2 popup activation ----------
async function runX2() {
  const srv = await start(), ff = new Firefox(); CUR = ff; const res = { engine: null, trials: [] };
  const variants = {
    a_sync_act: [true, `(()=>{const act=navigator.userActivation.isActive;const w=window.open('/popup.html?n=NAME','NAME');return {actAtOpen:act,ret:w!==null,wclosed:w?w.closed:null}})()`],
    b_after_locks_query_act: [true, `(async()=>{const a0=navigator.userActivation.isActive;await navigator.locks.query();const act=navigator.userActivation.isActive;const w=window.open('/popup.html?n=NAME','NAME');return {act0:a0,actAtOpen:act,ret:w!==null,wclosed:w?w.closed:null}})()`],
    c_after_1500ms_act: [true, `(async()=>{const a0=navigator.userActivation.isActive;await new Promise(r=>setTimeout(r,1500));const act=navigator.userActivation.isActive;const w=window.open('/popup.html?n=NAME','NAME');return {act0:a0,actAtOpen:act,ret:w!==null,wclosed:w?w.closed:null}})()`],
    e_after_6000ms_act: [true, `(async()=>{const a0=navigator.userActivation.isActive;await new Promise(r=>setTimeout(r,6000));const act=navigator.userActivation.isActive;const w=window.open('/popup.html?n=NAME','NAME');return {act0:a0,actAtOpen:act,ret:w!==null,wclosed:w?w.closed:null}})()`],
    d_sync_noact: [false, `(()=>{const act=navigator.userActivation.isActive;const w=window.open('/popup.html?n=NAME','NAME');return {actAtOpen:act,ret:w!==null,wclosed:w?w.closed:null}})()`],
  };
  try {
    await ff.launch(); res.engine = ff.name + ' ' + ff.version;
    for (const [vname, [act, body]] of Object.entries(variants)) for (let i = 0; i < N(5); i++) {
      const rec = { variant: vname, i, userActivationFlag: act }; const name = `name_${vname}_${i}`;
      const O = await ff.newTab(`${BASE}/o.html`);
      try {
        await ff.activate(O); await sleep(150);
        const before = (await ff.tree()).length; rec.contextsBefore = before; rec.openerVisible = await ff.ev(O, 'document.visibilityState');
        rec.result = await ff.ev(O, body.replaceAll('NAME', name), { act });
        await sleep(800); const after = await ff.tree(); rec.contextsAfter = after.length; rec.newContext = after.length > before;
        rec.popupUrls = after.filter(c => /popup\.html/.test(c.url)).map(c => c.url);
        for (const c of after) if (/popup\.html/.test(c.url)) await ff.close(c.context);
      } catch (e) { rec.error = String(e); } finally { await ff.close(O); }
      res.trials.push(rec);
    }
  } finally { await ff.shutdown(); srv.close(); }
  save('x2', res); return res;
}

// ---------- X3 freeze + hidden/visibilitychange ----------
async function runX3() {
  const srv = await start(), ff = new Firefox(); CUR = ff; const res = { engine: null, api: null, trials: [] };
  try {
    await ff.launch(); res.engine = ff.name + ' ' + ff.version;
    const V1 = await ff.newTab(`${BASE}/v.html?p=v1`); const V2 = await ff.newTab(`${BASE}/v.html?p=v2`);
    res.api = await ff.ev(V1, `({onfreeze_in_document:'onfreeze' in document, onresume_in_document:'onresume' in document, typeof_onfreeze:typeof document.onfreeze, typeof_onresume:typeof document.onresume, onfreeze_in_window:'onfreeze' in window, wasDiscarded_in_document:'wasDiscarded' in document, ua:navigator.userAgent, hasPageLifecycleFreezeEventCtor: typeof Event==='function'})`);
    for (let i = 0; i < N(5); i++) {
      const rec = { i };
      try {
        const mark = Date.now();
        await ff.activate(V1); await sleep(400);
        rec.afterActivateV1 = { v1: await ff.ev(V1, '({hidden:document.hidden,vs:document.visibilityState,focus:document.hasFocus()})'), v2: await ff.ev(V2, '({hidden:document.hidden,vs:document.visibilityState,focus:document.hasFocus()})') };
        const tk0 = await ff.ev(V1, 'window.__T.length'); const tHide = Date.now();
        await ff.activate(V2); await sleep(2500);
        rec.afterActivateV2 = { v1: await ff.ev(V1, '({hidden:document.hidden,vs:document.visibilityState,focus:document.hasFocus()})'), v2: await ff.ev(V2, '({hidden:document.hidden,vs:document.visibilityState,focus:document.hasFocus()})') };
        const tk1 = await ff.ev(V1, 'window.__T.length'); rec.v1TicksWhileHidden = { ticks: tk1 - tk0, windowMs: Date.now() - tHide, expectedIfUnthrottled: Math.round((Date.now() - tHide) / 50) };
        rec.v1Log = (await ff.ev(V1, LOGS)).filter(e => e.t >= mark).map(e => ({ ev: e.ev, v: e.v, hidden: e.hidden, dt: e.t - mark }));
        rec.v1HiddenReported = rec.afterActivateV2.v1.hidden === true; rec.v1VisibilitychangeToHidden = rec.v1Log.some(e => e.ev === 'vis' && e.v === 'hidden');
        rec.freezeOrResumeFired = rec.v1Log.some(e => e.ev === 'freeze' || e.ev === 'resume');
      } catch (e) { rec.error = String(e); }
      res.trials.push(rec);
    }
  } finally { await ff.shutdown(); srv.close(); }
  save('x3', res); return res;
}

// ---------- X4 tab unloading: attempt to drive about:unloads / discard from BiDi ----------
async function runX4() {
  const srv = await start(), ff = new Firefox(); CUR = ff; const res = { engine: null, attempts: [] };
  const att = async (label, fn) => { const r = { label }; try { r.result = await fn(); r.ok = true; } catch (e) { r.ok = false; r.error = String(e.message || e); } res.attempts.push(r); return r; };
  try {
    await ff.launch(); res.engine = ff.name + ' ' + ff.version;
    const H = await ff.newTab(`${BASE}/a.html?p=x4&feat=locks&rel=none`); const W = await ff.newTab(`${BASE}/b.html?p=x4`); await ff.activate(W);
    await att('browsingContext.navigate to about:unloads (new tab)', async () => { const U = await ff.newTab(); const r = await ff.nav(U, 'about:unloads'); return r; });
    await att('script: location.href = "about:unloads" from content', async () => { const U = await ff.newTab(`${BASE}/o.html`); await ff.ev(U, `(()=>{try{location.href='about:unloads';return 'assigned'}catch(e){return String(e)}})()`).catch(() => {}); await sleep(800); const t = (await ff.tree()).find(c => c.context === U); return { urlAfter: t && t.url }; });
    await att('script: window.open("about:unloads") with user activation', async () => { const U = await ff.newTab(`${BASE}/o.html`); const r = await ff.ev(U, `(()=>{const w=window.open('about:unloads','_blank');return {ret:w!==null}})()`, { act: true }); await sleep(800); return { r, urls: (await ff.tree()).map(c => c.url) }; });
    for (const m of ['browsingContext.discard', 'browsingContext.unload', 'browser.discardTab', 'moz:browsingContext.discard'])
      await att(`send ${m}`, () => ff.send(m, { context: H }));
    const t = await ff.send('session.status', {}).catch(e => ({ err: String(e) })); res.status = t;
    res.holderStillHolds = await ff.ev(H, 'window.snap()').catch(e => String(e));
    res.waiterLog = await ff.ev(W, LOGS);
  } finally { await ff.shutdown(); srv.close(); }
  save('x4', res); return res;
}

let CUR = null; for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, async () => { try { if (CUR) await CUR.shutdown(); } catch {} process.exit(130); });
const t0 = Date.now(); const tasks = { x1: () => runBf('x1', N(10)), x1b: () => runBf('x1b', N(10)), x1c: () => runBf('x1c', N(10)), iso: runIso, x2: runX2, x3: runX3, x4: runX4 };
for (const k of only) { const r = await tasks[k](); console.log(k, 'done', r.engine, Date.now() - t0, 'ms'); }
