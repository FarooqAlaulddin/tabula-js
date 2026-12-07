// prints raw per-trial tables from out/*.json
import { readFileSync, existsSync } from 'node:fs';
const rd = n => existsSync(`out/${n}.json`) ? JSON.parse(readFileSync(`out/${n}.json`)) : null;
const t = (h, rows) => console.log('| ' + h.join(' | ') + ' |\n|' + h.map(() => '---').join('|') + '|\n' + rows.map(r => '| ' + r.join(' | ') + ' |').join('\n') + '\n');
for (const n of ['x1a-cdp', 'x1a-discards']) { const d = rd(n); if (!d) continue; console.log('### ' + n + ' ' + d.version);
  t(['#', 'visA', 'freeze ev', 'resume ev', 'freeze ms', 'A ticks in freeze', 'precond', 'A resolved/request-then/posted (ms after freeze ev)', 'B granted before resume', 'B grant latency ms (from freeze ev)', 'B nudge before resume', 'B nudge ms after freeze', 'A cb-end ms', 'err'],
    d.rows.map(r => { const f = r.A?.find(e => e.ev === 'freeze')?.t; const g = e => { const x = r.A?.find(y => y.ev === e); return x ? x.t - f : 'none'; };
      return [r.trial, r.visA, r.freezeFired, r.resumeFired, r.freezeDurMs, r.ticksBetween, r.precondition, `${g('resolved-in-freeze')}/${g('request-then')}/${g('posted')}`, r.bGrantedBeforeResume, r.bGrantLatencyMs, r.bNudgeBeforeResume, r.bNudgeAfterFreezeMs, r.aCbEnd, r.error || '']; })); }
for (const n of ['x1b', 'x1b-control']) { const d = rd(n); if (!d) continue; console.log('### ' + n);
  t(['#', 'pagehide persisted', 'pageshow persisted (goBack)', 'documents loaded', 'B granted before nav', 'B grant latency ms (from navigate)', 'B granted by 3s', 'A held-count after back', 'A released-count', 'notRestoredReasons', 'err'],
    d.rows.map(r => [r.trial, JSON.stringify(r.pagehide), JSON.stringify(r.pageshows), r.loads, r.bGrantedBeforeNav, r.bGrantLatencyMs, r.bGrantedAfter3s, r.aHeldAfterBack, r.aReleased, r.notRestoredReasons, r.error || ''])); }
{ const d = rd('x2'); if (d) { console.log('### x2');
  t(['#', 'vis A/B/C', 'freeze ms', 'A ticks in freeze', 'precond', 'C watcher grant ms after B close', 'D query during freeze: t/B', 'A holds t/B per query (clientId == A self)', 'A watch-granted ms after resume', 'A nudges (count, ordered, before resume)', 'C nudges', 'err'],
    d.rows.map(r => { const s = r.snapDuring; const tb = s?.held.filter(x => x.n === 't/B'); const aId = s?.held.find(x => x.n === 'self/A')?.c; return [r.trial, r.vis && Object.values(r.vis).join('/'), r.freezeDurMs, r.ticksBetween, r.precondition, r.cGrantMs, tb ? tb.map(x => x.m).join(',') + ' x' + tb.length + ' pend=' + s.pending.length : 'n/a', tb ? tb.every(x => x.c === aId) : 'n/a', r.aWatchGrantAfterResumeMs, `${r.aNudgeSeq?.length}, ${r.aInOrder}, ${r.aNudgesBeforeResume}`, r.cNudges, r.error || '']; })); } }
