const now = () => performance.timeOrigin + performance.now();
const macro = () => new Promise(r => { const c = new MessageChannel(); c.port1.onmessage = () => { c.port1.close(); r(); }; c.port2.postMessage(0); });
const q = (a, p) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : null; };
const summ = a => ({ n: a.length, min: q(a, 0), p50: q(a, .5), p95: q(a, .95), max: q(a, 1) });
window.T = {
  now, macro, stop: false,
  hold(name) { return new Promise((res, rej) => { const done = navigator.locks.request(name, { mode: 'exclusive' }, () => new Promise(r => { res({ release: () => { r(); return done; }, done }); })); done.catch(rej); }); },
  async exp1(specs) {
    const out = [];
    for (const [label, name] of specs) {
      const r = { label, len: name.length };
      try {
        const h = await Promise.race([T.hold(name), new Promise((_, j) => setTimeout(() => j(new Error('timeout 8s')), 8000))]);
        r.requestOk = true;
        const s = await navigator.locks.query(); const m = s.held.filter(l => l.name === name);
        r.exactInHeld = m.length === 1;
        if (!r.exactInHeld) { const near = s.held.map(l => l.name).filter(n => n.length > 0)[0]; r.heldNames = s.held.map(l => l.name.length > 80 ? l.name.slice(0, 40) + '...(len ' + l.name.length + ')' : l.name); if (near) { let i = 0; while (i < near.length && near[i] === name[i]) i++; r.firstDiff = i; r.gotLen = near.length; r.gotCodes = [...near.slice(Math.max(0, i - 1), i + 3)].map(c => c.charCodeAt(0).toString(16)); } }
        await h.release();
      } catch (e) { r.requestOk = false; r.err = e.name + ': ' + String(e.message).slice(0, 100); }
      out.push(r);
    }
    return out;
  },
  async cycles({ n, order, docId }) {
    const out = [];
    for (let i = 0; i < n; i++) {
      const rec = {}; const claimId = 'c' + i, tok = Math.random().toString(36).slice(2);
      let roleRelease, markerH, ready;
      const readyP = new Promise(r => ready = r);
      rec.tReq = now();
      const roleP = navigator.locks.request('r:R', { ifAvailable: true }, async lock => {
        rec.tRoleGranted = now();
        if (!lock) { rec.fail = 1; ready(); return; }
        markerH = await T.hold(`m:R:${docId}:${claimId}:${tok}`);
        rec.tMarkerGranted = now(); ready();
        await new Promise(r => roleRelease = r);
      });
      await readyP; if (rec.fail) { out.push(rec); continue; }
      await macro();
      rec.tRelStart = now();
      if (order === 'marker-first') { await markerH.release(); rec.tFirstDone = now(); roleRelease(); await roleP; rec.tSecondDone = now(); }
      else { roleRelease(); await roleP; rec.tFirstDone = now(); await markerH.release(); rec.tSecondDone = now(); }
      out.push(rec);
    }
    return out;
  },
  async poll() {
    T.stop = false; const ts = [], st = [], t0s = []; let clientMismatch = 0, clientJoinOk = 0, dupRole = 0;
    while (!T.stop) {
      const a = now(); const s = await navigator.locks.query(); const b = now();
      const roles = s.held.filter(l => l.name === 'r:R'), ms = s.held.filter(l => l.name.startsWith('m:R:'));
      const code = roles.length && ms.length ? 1 : roles.length ? 2 : ms.length ? 3 : 0;
      if (code === 1) { if (roles[0].clientId === ms[0].clientId) clientJoinOk++; else clientMismatch++; }
      if (roles.length > 1) dupRole++;
      ts.push(b); t0s.push(a); st.push(code);
    }
    const counts = [0, 0, 0, 0]; st.forEach(c => counts[c]++);
    const runs = { 2: [], 3: [] };
    for (let i = 0; i < st.length; i++) if (st[i] === 2 || st[i] === 3) { let j = i; while (j + 1 < st.length && st[j + 1] === st[i]) j++; runs[st[i]].push({ span: ts[j] - ts[i], bound: (ts[j + 1] ?? ts[j]) - (ts[i - 1] ?? ts[i]) }); i = j; }
    const lat = ts.map((t, i) => t - t0s[i]);
    return { snapshots: ts.length, noneCount: counts[0], bothCount: counts[1], roleOnlyCount: counts[2], markerOnlyCount: counts[3], clientJoinOk, clientMismatch, dupRole,
      roleOnlyRuns: runs[2].length, markerOnlyRuns: runs[3].length,
      roleOnlySpanMs: summ(runs[2].map(r => r.span)), roleOnlyBoundMs: summ(runs[2].map(r => r.bound)),
      markerOnlySpanMs: summ(runs[3].map(r => r.span)), markerOnlyBoundMs: summ(runs[3].map(r => r.bound)),
      queryLatencyMs: summ(lat), durationMs: ts[ts.length - 1] - t0s[0] };
  },
  summ,
  async exp3(prefix) {
    const mkInstance = async docId => ({ docId, h: await T.hold('t:' + docId) });
    const i1 = await mkInstance(prefix + '-d1'), i2 = await mkInstance(prefix + '-d2');
    const s = await navigator.locks.query();
    const mine = s.held.filter(l => l.name.startsWith('t:' + prefix));
    const res = { held: mine.map(l => ({ name: l.name, clientId: l.clientId })), sameClientId: new Set(mine.map(l => l.clientId)).size === 1, distinctNames: new Set(mine.map(l => l.name)).size };
    T._i = [i1, i2]; return res;
  },
  async seen(prefix) { const s = await navigator.locks.query(); return s.held.filter(l => l.name.startsWith('t:' + prefix)).map(l => ({ name: l.name, clientId: l.clientId })); },
  async trials({ trials, churn }) {
    let ooo = 0, stale = 0, tie = 0; const seqOf = r => Math.max(-1, ...r.held.map(l => l.name).filter(n => n.startsWith('seq:')).map(n => +n.slice(4)));
    for (let i = 0; i < trials; i++) {
      let n = 0, r1i, r2i;
      const p1 = navigator.locks.query().then(r => { r1i = n++; return r; });
      const p2 = navigator.locks.query().then(r => { r2i = n++; return r; });
      const [a, b] = await Promise.all([p1, p2]);
      if (r2i < r1i) ooo++;
      if (churn && seqOf(b) < seqOf(a)) stale++;
      if (i % 50 === 0) await macro();
    }
    return { trials, outOfOrder: ooo, staleSeq: churn ? stale : null };
  },
  async churn() { T.stop = false; let n = 0; let prev = await T.hold('seq:' + (++n)); while (!T.stop) { const h = await T.hold('seq:' + (++n)); await prev.release(); prev = h; await macro(); } await prev.release(); return n; },
  async regSW() { const r = await navigator.serviceWorker.register('/sw.js'); await navigator.serviceWorker.ready; if (!navigator.serviceWorker.controller) await new Promise(res => { navigator.serviceWorker.addEventListener('controllerchange', res, { once: true }); setTimeout(res, 3000); }); navigator.serviceWorker.onmessage = e => { window.__swRes = e.data; }; return { controller: !!navigator.serviceWorker.controller }; },
  vis() { return { id: window.__id, vs: document.visibilityState, focus: document.hasFocus(), act: navigator.userActivation.isActive }; },
};
