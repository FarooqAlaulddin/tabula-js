import { test, BrowserContext, Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const URL1 = 'http://localhost:5301/blank.html';
const URL2 = 'http://localhost:5301/blank2.html';
const URLX = 'http://127.0.0.1:5301/blank.html';
const s8 = (s: string) => (s ? String(s).slice(0, 8) : s);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function rec(id: string, project: string, browser: any, page: Page | null, data: any) {
  const ua = page ? await page.evaluate(() => navigator.userAgent).catch(() => 'n/a') : 'n/a';
  const out = { id, project, browserVersion: browser.version(), ua, data };
  const dir = join(__dirname, 'out');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${project}-${id}.json`), JSON.stringify(out, null, 1));
  console.log('OBS ' + JSON.stringify(out));
}
async function np(ctx: BrowserContext, url = URL1) { const p = await ctx.newPage(); await p.goto(url); return p; }
const q = (p: Page) => p.evaluate(async () => {
  const r = await navigator.locks.query();
  return { held: r.held!.map((l) => ({ name: l.name, mode: l.mode, clientId: l.clientId })), pending: r.pending!.map((l) => ({ name: l.name, mode: l.mode, clientId: l.clientId })) };
});
const red = (r: any) => ({ held: r.held.map((l: any) => ({ ...l, clientId: s8(l.clientId) })), pending: r.pending.map((l: any) => ({ ...l, clientId: s8(l.clientId) })) });
async function until(fn: () => Promise<boolean>, ms = 3000) { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await sleep(5); } return false; }

test('A1 query shape', async ({ context, browser }, ti) => {
  const A = await np(context), B = await np(context), C = await np(context);
  await A.evaluate(() => (window as any).H.hold('x'));
  await B.evaluate(() => (window as any).H.wait('x'));
  await until(async () => (await q(C)).pending.length === 1);
  const r = await q(C);
  const ok = r.held.length === 1 && r.pending.length === 1 && !!r.held[0].clientId && !!r.pending[0].clientId && r.held[0].name === 'x' && r.pending[0].name === 'x';
  await rec('A1', ti.project.name, browser, C, { raw: red(r), heldClientIdsDistinct: r.held[0].clientId !== r.pending[0].clientId, ok });
});

test('A2 clientId per document', async ({ context, browser }, ti) => {
  const A = await np(context), B = await np(context);
  await A.evaluate(async () => { await (window as any).H.hold('a1'); await (window as any).H.hold('a2'); });
  await B.evaluate(() => (window as any).H.hold('b1'));
  const before = await q(B);
  await A.reload();
  const mid = await q(B);
  await A.evaluate(() => (window as any).H.hold('a1'));
  const after = await q(B);
  const id = (r: any, n: string) => r.held.find((l: any) => l.name === n)?.clientId;
  const same = id(before, 'a1') === id(before, 'a2');
  const differ = id(before, 'b1') !== id(before, 'a1');
  const changed = id(after, 'a1') !== id(before, 'a1');
  await rec('A2', ti.project.name, browser, A, { before: red(before), afterReloadBeforeReacquire: red(mid), afterReacquire: red(after), a1EqA2: same, b1DiffersFromA: differ, idChangedAfterReload: changed, ok: same && differ && changed });
});

test('A3 watcher death', async ({ context, browser, browserName }, ti) => {
  const results: any = {};
  async function scenario(kind: string) {
    const name = `tab:B-${kind}`;
    const A = await np(context);
    let B: Page = await np(context);
    if (kind === 'e') {
      await B.close();
      const popupP = context.waitForEvent('page');
      await A.evaluate(() => { (window as any).__pop = window.open('/blank.html'); });
      B = await popupP; await B.waitForLoadState();
      await B.waitForFunction(() => !!(window as any).H);
    }
    await B.evaluate((n) => (window as any).H.hold(n), name);
    await A.evaluate((n) => (window as any).H.wait(n), name);
    await until(async () => (await q(A)).pending.some((l: any) => l.name === name));
    const t0 = Date.now();
    let note = '';
    try {
      if (kind === 'a') await B.close();
      else if (kind === 'b') await B.goto(URLX);
      else if (kind === 'c') await B.goto(URL2);
      else if (kind === 'd') {
        if (browserName !== 'chromium') return 'UNTESTABLE-HERE: no renderer crash API outside Chromium';
        const cdp = await context.newCDPSession(B);
        cdp.send('Page.crash').catch(() => {}); await sleep(50); note = 'Page.crash sent (not awaited; send never resolves for crashed target)';
      } else if (kind === 'e') {
        await B.evaluate(() => window.close()).catch(() => {});
        await until(async () => B.isClosed(), 3000);
        note = 'popupClosed=' + B.isClosed();
      }
    } catch (e: any) { note = 'action err ' + String(e.message).slice(0, 100); }
    const ok = await until(async () => (await A.evaluate((n) => (window as any).__g[n] ?? null, name)) !== null, 6000);
    const g = await A.evaluate((n) => (window as any).__g[n] ?? null, name).catch(() => null);
    const out = { granted: ok, latencyMs: g ? g - t0 : null, note };
    await A.close().catch(() => {});
    return out;
  }
  for (const k of ['a', 'b', 'c', 'd', 'e']) { console.log('scenario', k); results[k] = await scenario(k); console.log('done', k, JSON.stringify(results[k])); }
  // (d) via chrome://crash
  if (browserName === 'chromium') {
    const A = await np(context); const B = await np(context);
    await B.evaluate(() => (window as any).H.hold('tab:B-d2')); await A.evaluate(() => (window as any).H.wait('tab:B-d2'));
    await until(async () => (await q(A)).pending.length > 0);
    const t0 = Date.now(); let err = '';
    await B.goto('chrome://crash', { timeout: 3000 }).catch((e) => { err = String(e.message).slice(0, 80); });
    const ok = await until(async () => (await A.evaluate(() => (window as any).__g['tab:B-d2'] ?? null)) !== null, 6000);
    const g = await A.evaluate(() => (window as any).__g['tab:B-d2'] ?? null);
    results.d_chromeCrashUrl = { granted: ok, latencyMs: g ? g - t0 : null, note: err };
  }
  const all = Object.values(results).filter((r: any) => typeof r === 'object') as any[];
  const ok = all.every((r) => r.granted && r.latencyMs <= 1000);
  await rec('A3', ti.project.name, browser, await np(context), { results, allWithin1000ms: ok });
});

test('A8 query cost', async ({ context, browser }, ti) => {
  const N = 20; const pages: Page[] = [];
  for (let i = 0; i < N; i++) pages.push(await np(context));
  await Promise.all(pages.map((p, i) => p.evaluate(async (i) => { for (let k = 0; k < 3; k++) await (window as any).H.hold(`p${i}-${k}`); }, i)));
  await Promise.all(pages.map((p, i) => p.evaluate((i) => (window as any).H.wait(`p${(i + 1) % 20}-0`), i)));
  await until(async () => (await q(pages[0])).pending.length === N, 10000);
  const res = await pages[0].evaluate(async () => {
    const meas = async (n: number) => { const t: number[] = []; let sz = 0; for (let i = 0; i < n; i++) { const a = performance.now(); const r = await navigator.locks.query(); t.push(performance.now() - a); sz = r.held!.length * 1000 + r.pending!.length; } return { t, sz }; };
    for (let i = 0; i < 5; i++) await navigator.locks.query();
    const m = await meas(100);
    const s = [...m.t].sort((a, b) => a - b);
    const p = (x: number) => s[Math.min(s.length - 1, Math.floor(x * s.length))];
    return { n: s.length, heldCount: Math.floor(m.sz / 1000), pendingCount: m.sz % 1000, minMs: s[0], p50Ms: p(0.5), p95Ms: p(0.95), p99Ms: p(0.99), maxMs: s[s.length - 1], meanMs: m.t.reduce((a, b) => a + b, 0) / m.t.length };
  });
  await rec('A8', ti.project.name, browser, pages[0], { ...res, p95Under5ms: res.p95Ms < 5 });
});

test('A13 steal', async ({ context, browser }, ti) => {
  const A = await np(context), B = await np(context);
  await A.evaluate(() => (window as any).H.hold('x'));
  const t0 = Date.now();
  await B.evaluate(() => (window as any).H.hold('x', { steal: true }));
  const bGrant = await B.evaluate(() => (window as any).__g['x']);
  await until(async () => (await A.evaluate(() => (window as any).__res['x'] ?? null)) !== null, 2000);
  const aRes = await A.evaluate(() => (window as any).__res['x'] ?? null);
  const r = await q(B);
  await rec('A13', ti.project.name, browser, A, { bGrantLatencyMs: bGrant - t0, aHeldPromiseOutcome: aRes, afterQuery: red(r), ok: aRes === 'AbortError' && bGrant - t0 < 500 });
});

test('A14 clientId vs SW Client.id', async ({ context, browser }, ti) => {
  const A = await np(context);
  const B = await np(context);
  const out: any = {};
  for (const [label, P] of [['A', A], ['B', B]] as const) {
    await P.evaluate(() => (window as any).H.hold('sw-' + Math.random().toString(36).slice(2, 6)));
  }
  const r = await P_reg(A);
  async function P_reg(P: Page) {
    return P.evaluate(async () => {
      try {
        const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
        await navigator.serviceWorker.ready;
        const sw = reg.active || reg.waiting || reg.installing;
        const reply: any = await new Promise((res, rej) => {
          const to = setTimeout(() => rej(new Error('timeout')), 5000);
          navigator.serviceWorker.addEventListener('message', (e) => { clearTimeout(to); res(e.data); }, { once: true });
          sw!.postMessage('ping');
        });
        return { reply, controlled: !!navigator.serviceWorker.controller };
      } catch (e: any) { return { error: e.name + ': ' + e.message }; }
    });
  }
  if ((r as any).error) { await rec('A14', ti.project.name, browser, A, { error: (r as any).error, verdict: 'UNTESTABLE-HERE' }); return; }
  const rb: any = await P_reg(B);
  // lock clientIds and per-page names
  const qa = await q(A);
  const aNames = await A.evaluate(() => Object.keys((window as any).__rel));
  const bNames = await B.evaluate(() => Object.keys((window as any).__rel));
  const aId = qa.held.find((l: any) => aNames.includes(l.name))!.clientId;
  const bId = qa.held.find((l: any) => bNames.includes(l.name))!.clientId;
  out.A = { lockClientId: s8(aId), swSourceId: s8((r as any).reply.sourceId), equalToSource: aId === (r as any).reply.sourceId, inMatchAll: (r as any).reply.matchAll.includes(aId), matchAllCount: (r as any).reply.matchAll.length, controlled: (r as any).controlled };
  out.B = { lockClientId: s8(bId), swSourceId: s8(rb.reply.sourceId), equalToSource: bId === rb.reply.sourceId, inMatchAll: rb.reply.matchAll.includes(bId), matchAllCount: rb.reply.matchAll.length };
  out.matchAllIds = rb.reply.matchAll.map(s8);
  // after reload + reclaim (controlled page)
  await A.reload();
  await A.evaluate(() => (window as any).H.hold('sw-after'));
  const r2: any = await A.evaluate(async () => { const reg = await navigator.serviceWorker.ready; const reply: any = await new Promise((res) => { navigator.serviceWorker.addEventListener('message', (e) => res(e.data), { once: true }); reg.active!.postMessage('ping'); }); return { reply, controlled: !!navigator.serviceWorker.controller }; });
  const q2 = await q(A);
  const id2 = q2.held.find((l: any) => l.name === 'sw-after')!.clientId;
  out.AafterReload = { lockClientId: s8(id2), swSourceId: s8(r2.reply.sourceId), equalToSource: id2 === r2.reply.sourceId, inMatchAll: r2.reply.matchAll.includes(id2), controlled: r2.controlled };
  await A.evaluate(async () => { for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister(); });
  await rec('A14', ti.project.name, browser, A, { ...out, ok: out.A.equalToSource && out.B.equalToSource && out.AafterReload.equalToSource });
});

test('A15/A19 leader handover and order', async ({ context, browser }, ti) => {
  const trials: any[] = [];
  for (let t = 0; t < 5; t++) {
    const pages: Page[] = [];
    for (let i = 0; i < 5; i++) {
      const p = await np(context); pages.push(p);
      await p.evaluate(() => { (window as any).H.wait('leader'); });
      await until(async () => { const r = await q(p); return [...r.held, ...r.pending].some((l: any) => l.name === 'leader' && l.clientId === undefined ? false : true) && (await q(p)).held.length + (await q(p)).pending.length === i + 1; }, 3000);
    }
    const alive = [0, 1, 2, 3, 4]; const order: number[] = []; const lat: (number | null)[] = [];
    // initial holder is page0
    const first = await Promise.all(pages.map((p) => p.evaluate(() => (window as any).__g['leader'] ?? null)));
    order.push(first.findIndex((g) => g !== null));
    while (alive.length > 1) {
      const holder = order[order.length - 1];
      const t0 = Date.now();
      await pages[holder].close();
      alive.splice(alive.indexOf(holder), 1);
      let next = -1;
      await until(async () => {
        for (const i of alive) { const g = await pages[i].evaluate(() => (window as any).__g['leader'] ?? null); if (g !== null) { next = i; lat.push(g - t0); return true; } }
        return false;
      }, 5000);
      if (next < 0) { lat.push(null); order.push(-1); break; }
      order.push(next);
    }
    trials.push({ grantOrder: order, handoverLatenciesMs: lat, fifo: order.join(',') === '0,1,2,3,4' });
    for (const p of pages) await p.close().catch(() => {});
  }
  const lats = trials.flatMap((x) => x.handoverLatenciesMs).filter((x) => x !== null) as number[];
  lats.sort((a, b) => a - b);
  await rec('A15_A19', ti.project.name, browser, await np(context), { trials, allFifo: trials.every((x) => x.fifo), latencyMs: { n: lats.length, min: lats[0], median: lats[Math.floor(lats.length / 2)], max: lats[lats.length - 1] } });
});

test('A9 EventTarget listener isolation', async ({ page, browser }, ti) => {
  await page.goto(URL1);
  const r = await page.evaluate(async () => {
    const errs: string[] = []; const viaEvent: string[] = [];
    window.onerror = (m) => { errs.push('onerror:' + String(m)); return true; };
    window.addEventListener('error', (e) => { viaEvent.push(String(e.message)); });
    const log: string[] = []; const et = new EventTarget();
    et.addEventListener('x', () => log.push('1'));
    et.addEventListener('x', () => { log.push('2'); throw new Error('boom'); });
    et.addEventListener('x', () => log.push('3'));
    let threw = false, ret: any;
    try { ret = et.dispatchEvent(new Event('x')); } catch { threw = true; }
    await new Promise((r) => setTimeout(r, 50));
    // custom reportError use
    const hasReportError = typeof (window as any).reportError === 'function';
    return { log, dispatchThrew: threw, dispatchReturn: ret, onerror: errs, errorEventListener: viaEvent, hasReportError };
  });
  const ok = r.log.join('') === '123' && !r.dispatchThrew && r.errorEventListener.length === 1;
  await rec('A9', ti.project.name, browser, page, { ...r, ok });
});

test('A10 AbortSignal teardown', async ({ context, browser }, ti) => {
  const A = await np(context), B = await np(context);
  await A.evaluate(() => (window as any).H.hold('held'));
  const r = await B.evaluate(async () => {
    const out: any = {};
    const ac = new AbortController(); const et = new EventTarget(); let n = 0;
    et.addEventListener('x', () => n++, { signal: ac.signal });
    et.dispatchEvent(new Event('x')); const before = n;
    // pending request with controller signal
    let pendingGranted = false; let pendingErr: string | null = null;
    const p1 = navigator.locks.request('held', { signal: ac.signal }, () => { pendingGranted = true; }).catch((e) => { pendingErr = e.name; });
    // pending request via AbortSignal.any with timeout
    out.hasAbortSignalAny = typeof (AbortSignal as any).any === 'function';
    let anyErr: any = null, anyGranted = false;
    let p2: Promise<any> = Promise.resolve();
    if (out.hasAbortSignalAny) {
      const sig = (AbortSignal as any).any([ac.signal, AbortSignal.timeout(60000)]);
      p2 = navigator.locks.request('held', { signal: sig }, () => { anyGranted = true; }).catch((e) => { anyErr = e.name; });
    }
    // granted lock with signal; abort afterwards should not affect it
    const ac2 = new AbortController(); let grantedHeld = false; let g2res: string | null = null;
    let rel2: any;
    const p3 = navigator.locks.request('free-lock', { signal: ac2.signal }, () => new Promise((r) => { grantedHeld = true; rel2 = r; })).then(() => { g2res = 'released'; }, (e) => { g2res = e.name; });
    await new Promise((r) => setTimeout(r, 50));
    const q1 = await navigator.locks.query();
    out.pendingBeforeAbort = q1.pending!.filter((l) => l.name === 'held').length;
    ac.abort(); ac2.abort();
    await Promise.all([p1, p2]);
    await new Promise((r) => setTimeout(r, 50));
    et.dispatchEvent(new Event('x'));
    const q2 = await navigator.locks.query();
    out.listenerCountBeforeAbort = before; out.listenerCountAfterAbortDispatch = n;
    out.pendingRejectedWith = pendingErr; out.pendingGranted = pendingGranted;
    out.anyRejectedWith = anyErr; out.anyGranted = anyGranted;
    out.grantedLockStillHeldAfterAbort = q2.held!.some((l) => l.name === 'free-lock'); out.grantedLockPromiseSettledEarly = g2res;
    out.pendingAfterAbort = q2.pending!.filter((l) => l.name === 'held').length;
    rel2 && rel2();
    // timeout-only signal reason
    let toErr: any = null;
    await navigator.locks.request('held', { signal: AbortSignal.timeout(100) }, () => {}).catch((e) => { toErr = e.name; });
    out.timeoutSignalRejectedWith = toErr;
    // AbortSignal.any: timeout wins
    if (out.hasAbortSignalAny) { let e2: any = null; const s = (AbortSignal as any).any([new AbortController().signal, AbortSignal.timeout(100)]); await navigator.locks.request('held', { signal: s }, () => {}).catch((e) => { e2 = e.name; }); out.anyTimeoutRejectedWith = e2; }
    return out;
  });
  const ok = r.listenerCountAfterAbortDispatch === r.listenerCountBeforeAbort && r.pendingRejectedWith === 'AbortError' && !r.pendingGranted && r.grantedLockStillHeldAfterAbort;
  await rec('A10', ti.project.name, browser, B, { ...r, ok });
});

test('A2b clientId stability across navigations', async ({ context, browser }, ti) => {
  const A = await np(context);
  const idOf = async (tag: string) => {
    await A.evaluate((t) => (window as any).H.hold('probe-' + t), tag);
    const r = await q(A);
    return s8(r.held.find((l: any) => l.name === 'probe-' + tag)!.clientId);
  };
  const seq: Record<string, string> = {};
  seq.initial = await idOf('0');
  await A.reload(); seq.afterPlaywrightReload = await idOf('1');
  await Promise.all([A.waitForEvent('load'), A.evaluate(() => location.reload())]); seq.afterLocationReload = await idOf('2');
  await A.goto(URL1); seq.afterGotoSameUrl = await idOf('3');
  await A.goto(URL2); seq.afterGotoOtherSameOriginPage = await idOf('4');
  await A.goto(URLX); seq.afterGotoCrossOrigin = await idOf('5');
  await A.goto(URL1); seq.afterBackToOrigin = await idOf('6');
  await A.reload(); seq.afterSecondReload = await idOf('7');
  const vals = Object.values(seq);
  await rec('A2b', ti.project.name, browser, A, { seq, distinctIds: new Set(vals).size, ofTotal: vals.length });
});
