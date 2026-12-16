// Experiments 1-4 (A31-A34). usage: node exp-locks.mjs [engine ...]  (default all four). Headless only.
import { makeDriver, ENGINES, BASE, sleep } from './lib.mjs';
import { writeFileSync } from 'node:fs';
const engines = process.argv.slice(2).length ? process.argv.slice(2) : ENGINES;
const CYC = +(process.env.CYCLES || 500), TR = +(process.env.TRIALS || 1000);
const all = {};
for (const eng of engines) {
  const d = await makeDriver(eng); const out = all[eng] = { version: d.version };
  console.log('==', eng, d.version);
  try {
    const ctx = await d.newContext('shared'); const nw = { newWindow: true };
    const P = async id => d.newPage(ctx, `${BASE}/page.html?id=${id}`, nw);
    const A = await P('A'), C = await P('C');
    // --- A31
    const fill = n => 't:' + 'x'.repeat(n - 2);
    const specs = [['len64', fill(64)], ['len512', fill(512)], ['len2048', fill(2048)], ['len16384', fill(16384)],
      ['len32768', fill(32768)], ['len65536', fill(65536)], ['len262144', fill(262144)], ['len1048576', fill(1048576)],
      ['colons', 'r:a:b::c:'], ['slashes', 'r:a/b\\c//d'], ['marker-shape', 'm:R:doc-1:claim-1:tok-1'],
      ['unicode-cjk', 'r:日本語ロール'], ['emoji-astral', 'r:\u{1F600}x'], ['combining', 'r:e\u0301'], ['rtl', 'r:\u05e9\u05dc\u05d5\u05dd'],
      ['json', JSON.stringify({ role: 'R', doc: 'd', n: [1, 2, { x: '"q"\\' }] })], ['json-2k', JSON.stringify({ k: 'y'.repeat(2000), a: [1, { b: ':/' }] })],
      ['space-newline-tab', 'r: a\n\tb '], ['percent-pct', 'r:%2F%00'], ['nul', 'r:a\u0000b'], ['lone-surrogate', 'r:a\ud800b'], ['empty', ''], ['leading-dash', '-r:x']];
    out.a31 = await d.ev(A, `T.exp1(${JSON.stringify(specs)})`);
    // --- A32
    out.a32 = {};
    for (const order of ['marker-first', 'role-first']) {
      const pc = d.ev(C, 'T.poll()'); await sleep(300);
      const cyc = await d.ev(A, `T.cycles(${JSON.stringify({ n: CYC, order, docId: 'docA' })})`);
      await sleep(100); await d.ev(C, 'T.stop = true; 1'); const poll = await pc;
      const ok = cyc.filter(c => !c.fail);
      const claimW = ok.map(c => c.tMarkerGranted - c.tRoleGranted), relW = ok.map(c => c.tSecondDone - c.tRelStart);
      const sm = a => d.ev(A, `T.summ(${JSON.stringify(a)})`);
      out.a32[order] = { cycles: CYC, failedClaims: cyc.length - ok.length, aSideClaimGapMs: await sm(claimW), aSideReleaseSpanMs: await sm(relW), poll };
      console.log(order, JSON.stringify({ roleOnly: poll.roleOnlyCount, markerOnly: poll.markerOnlyCount, both: poll.bothCount, snaps: poll.snapshots }));
    }
    // --- A33
    const r3 = await d.ev(A, `T.exp3('s6')`);
    const Bp = await P('B3'); const r3b = await d.ev(Bp, `T.exp3('s6b')`);
    const seenFromC = await d.ev(C, `T.seen('s6')`);
    const seenAll = await d.ev(C, `navigator.locks.query().then(s=>s.held.filter(l=>l.name.startsWith('t:s6')).map(l=>({name:l.name,clientId:l.clientId})))`);
    // iframe in A
    const fr = await d.ev(A, `(async()=>{const f=document.createElement('iframe');f.src='/page.html?id=F';document.body.appendChild(f);await new Promise(r=>f.onload=r);const h=await f.contentWindow.T.hold('t:s6-frame');const s=await navigator.locks.query();const m=s.held.filter(l=>l.name.startsWith('t:s6-')&&!l.name.startsWith('t:s6b'));await h.release();return m.map(l=>({name:l.name,clientId:l.clientId}))})()`);
    out.a33 = { pageA: r3, pageB: r3b, seenFromC: seenFromC, iframeProbeFromA: fr, crossPageDistinctClientId: r3.held[0].clientId !== r3b.held[0].clientId };
    // --- A34
    out.a34 = {};
    out.a34.plain = await d.ev(C, `T.trials(${JSON.stringify({ trials: TR, churn: false })})`);
    const ch = d.ev(A, 'T.churn()'); await sleep(200);
    out.a34.churn = await d.ev(C, `T.trials(${JSON.stringify({ trials: TR, churn: true })})`);
    await d.ev(A, 'T.stop=true; 1'); out.a34.churnCount = await ch;
    // also two queries from two different pages are not ordered - skipped
    console.log('a34', JSON.stringify(out.a34));
  } catch (e) { out.error = String(e.stack || e); console.error(e); }
  try { await d.close(); } catch {}
}
writeFileSync(new URL(`./out/exp-locks-${engines.join('+')}.json`, import.meta.url), JSON.stringify(all, null, 1));
