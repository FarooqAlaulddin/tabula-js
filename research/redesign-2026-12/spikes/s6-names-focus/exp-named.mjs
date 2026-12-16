// A36 named target after opener reload. usage: node exp-named.mjs [engine...]; real-chrome = raw CDP headless, genuine Input click.
import { makeDriver, ENGINES, BASE, sleep } from './lib.mjs';
import { writeFileSync } from 'node:fs';
const engines = process.argv.slice(2).length ? process.argv.slice(2) : ['real-chrome', 'chromium', 'firefox', 'webkit'];
const all = {};
for (const eng of engines) {
  const d = await makeDriver(eng); const out = all[eng] = { version: d.version, relaxedPopups: eng !== 'real-chrome', variants: [] };
  console.log('==', eng, d.version);
  const ctx = await d.newContext('shared');
  const ready = async p => { for (let i = 0; i < 60; i++) { try { if (await d.ev(p, `document.readyState==='complete' && !!window.T`)) return; } catch {} await sleep(150); } };
  const info = async (p) => { try { return await d.ev(p, `({href:location.href,id:window.__id,name:window.name})`); } catch (e) { return 'err ' + e.message.slice(0, 80); } };
  async function variant(label, mid, again) {
    const A = await d.newPage(ctx, BASE + '/page.html?id=A', { newWindow: true });
    const row = { label };
    await d.ev(A, `window.__next = () => { window.__w = window.open('${BASE}/page.html?id=L1', 'ledger'); }; 1`);
    const s0 = await d.snapshot(); await d.click(A, 60, 50); const L = await d.newSince(s0, 4000); row.opened = !!L; if (!L) { out.variants.push(row); await d.closePage(A); return; }
    await sleep(400); row.ledgerBefore = await info(L); row.pagesAfterFirstOpen = await d.pages();
    await mid(A, L, row); await sleep(300);
    // A (possibly new document) reopens
    const s1 = await d.snapshot(); const pagesBefore = await d.pages(); row.pagesBeforeReopen = pagesBefore;
    row.aDocBeforeReopen = await info(A); row.hasWProxy = await d.ev(A, 'typeof window.__w');
    await d.ev(A, `window.__next = () => { try { const w2 = window.open(${JSON.stringify(again)}, 'ledger'); const r = { isNull: w2 === null }; try { r.href = w2.location.href; r.id = w2.__id; r.closed = w2.closed; } catch (e) { r.err = e.name; } window.__r = r; } catch (e) { window.__r = { thrown: String(e) }; } }; window.__r = null; 1`);
    await d.click(A, 60, 50); await sleep(1200);
    row.reopenResult = await d.ev(A, 'window.__r'); const pagesAfter = await d.pages(); row.pagesAfterReopen = pagesAfter;
    const extra = (await d.snapshot()); const newer = d.newSince ? await d.newSince(s1, 300) : null; row.newPageCreated = !!newer || pagesAfter > pagesBefore;
    row.ledgerAfter = await info(L); row.verdict = row.newPageCreated ? 'NEW window' : 'REUSED existing window';
    out.variants.push(row); console.log(label, row.verdict, JSON.stringify(row.reopenResult), `pages ${pagesBefore}->${pagesAfter}`);
    for (const p of [...(d.all || [])]) await d.closePage(p).catch(() => {});
    if (eng === 'real-chrome') { for (const t of await d.pageTargets()) await d.send('Target.closeTarget', { targetId: t.targetId }).catch(() => {}); }
    await sleep(300);
  }
  const reload = async A => { await d.ev(A, 'setTimeout(()=>location.reload(),10);1'); await sleep(1200); await ready(A); };
  try {
    await variant('1 control: no reload, open("", "ledger")', async () => {}, '');
    await variant('2 A reloads, open("", "ledger")', async A => reload(A), '');
    await variant('3 A reloads, open(url, "ledger")', async A => reload(A), BASE + '/page.html?id=L2');
    await variant('4 A same-origin navigation (new page), open("", "ledger")', async A => { await d.ev(A, `setTimeout(()=>{location.href='${BASE}/page.html?id=A2'},10);1`); await sleep(1200); await ready(A); }, '');
    await variant('5 ledger window reloads, A unchanged, open("", "ledger")', async (A, L) => { await d.ev(L, 'setTimeout(()=>location.reload(),10);1'); await sleep(1200); }, '');
    await variant('6 A reloads twice, open("", "ledger")', async A => { await reload(A); await reload(A); }, '');
  } catch (e) { out.error = String(e.stack || e); console.error(e); }
  try { await d.close(); } catch {}
}
writeFileSync(new URL(`./out/exp-named-${engines.join('+')}.json`, import.meta.url), JSON.stringify(all, null, 1));
