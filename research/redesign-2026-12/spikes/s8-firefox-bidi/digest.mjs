// Reads out/*.json and prints the tables used in RESULTS-S8.md to out/digest.md
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
const D = new URL('./out/', import.meta.url).pathname; const ld = n => existsSync(D + n + '.json') ? JSON.parse(readFileSync(D + n + '.json')) : null;
const cnt = (a, f) => a.filter(f).length; const rng = a => { a = a.filter(x => x != null); return a.length ? `${Math.min(...a)}..${Math.max(...a)}` : 'n/a'; };
let o = '';
for (const cfg of ['default', 'blockeron']) {
  o += `\n# config: ${cfg}\n`;
  for (const m of ['x1', 'x1b', 'x1c']) { const r = ld(`${m}-${cfg}`); if (!r) continue; const T = r.trials, ok = T.filter(t => !t.error);
    o += `\n## ${m} (${r.engine}), ${T.length} trials, ${T.length - ok.length} harness errors\n`;
    o += `- pagehide.persisted true: ${cnt(ok, t => t.pagehidePersisted === true)}/${ok.length}\n- pageshow.persisted true on return (A cached, same document, 1 load): ${cnt(ok, t => t.cached)}/${ok.length}\n`;
    o += `- B granted: ${cnt(ok, t => t.bGranted)}/${ok.length}; before A returned: ${cnt(ok, t => t.bGrantedBeforeBack)}/${ok.length}; ms after A pagehide: ${rng(ok.map(t => t.grantMsAfterPagehide))}; ms after nav start: ${rng(ok.map(t => t.grantMsAfterNavStart))}\n`;
    o += `- A clientId same before nav and after return: ${cnt(ok, t => t.clientId.aSameAcrossNav === true)}/${ok.length}; differs from B: ${cnt(ok, t => t.clientId.aDiffersFromB === true)}/${ok.length}\n`;
    const c = ok.filter(t => t.cached); if (c.length) o += `- among cached trials (${c.length}): clientId same ${cnt(c, t => t.clientId.aSameAcrossNav === true)}/${c.length}; B granted ${cnt(c, t => t.bGranted)}/${c.length}\n`;
    const nc = ok.filter(t => !t.cached); if (nc.length) o += `- among not-cached trials (${nc.length}): B granted ${cnt(nc, t => t.bGranted)}/${nc.length}, clientId same ${cnt(nc, t => t.clientId.aSameAcrossNav === true)}/${nc.length}, A load events seen: ${[...new Set(nc.map(t => t.loadCount))]}\n`;
    const q = ok.map(t => (t.aLog.find(e => e.ev === 'query-on-pageshow') || {}).snap).filter(Boolean); if (q.length) o += `- query() on restore (before re-request): held entries ${rng(q.map(s => s.held.length))} (just B's leader expected), pending ${rng(q.map(s => s.pending.length))}\n`;
    o += `- A visibility at nav: ${[...new Set(ok.map(t => t.aVisBefore))]}; B: ${[...new Set(ok.map(t => t.bVisBefore))]}\n`;
  }
  const iso = ld(`iso-${cfg}`); if (iso) { o += `\n## iso (${iso.engine})\n| variant | cached / trials |\n|---|---|\n`; const by = {}; for (const t of iso.trials) (by[t.label] ||= []).push(t); for (const [k, v] of Object.entries(by)) o += `| ${k} | ${cnt(v, t => t.cached)}/${v.length} |\n`; }
  const x2 = ld(`x2-${cfg}`); if (x2) { o += `\n## x2 (${x2.engine})\n| variant | window returned | new browsing context | actAtOpen true | trials |\n|---|---|---|---|---|\n`; const by = {}; for (const t of x2.trials) (by[t.variant] ||= []).push(t); for (const [k, v] of Object.entries(by)) o += `| ${k} | ${cnt(v, t => t.result && t.result.ret)} | ${cnt(v, t => t.newContext)} | ${cnt(v, t => t.result && t.result.actAtOpen)} | ${v.length} |\n`; }
  const x3 = ld(`x3-${cfg}`); if (x3) { const T = x3.trials; o += `\n## x3 (${x3.engine})\n- api: ${JSON.stringify(x3.api)}\n- trials ${T.length}: background tab hidden===true ${cnt(T, t => t.v1HiddenReported)}, visibilitychange->hidden fired ${cnt(T, t => t.v1VisibilitychangeToHidden)}, freeze/resume fired ${cnt(T, t => t.freezeOrResumeFired)}, foreground visible ${cnt(T, t => t.afterActivateV2 && t.afterActivateV2.v2.vs === 'visible')}\n- hidden-tab setInterval(50) ticks per ~2.5 s: ${rng(T.map(t => t.v1TicksWhileHidden && t.v1TicksWhileHidden.ticks))} (unthrottled would be ~50)\n`; }
  const x4 = ld(`x4-${cfg}`); if (x4) { o += `\n## x4 (${x4.engine})\n`; for (const a of x4.attempts) o += `- ${a.label}: ${a.ok ? 'ok ' : 'FAILED '}${JSON.stringify(a.result || a.error)}\n`; }
}
writeFileSync(D + 'digest.md', o); console.log(o);
