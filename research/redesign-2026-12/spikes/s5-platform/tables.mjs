import { readFileSync } from 'node:fs';
const j = f => JSON.parse(readFileSync(new URL('./out/' + f, import.meta.url)));
const E = ['chromium', 'firefox', 'webkit', 'real-chrome'];
// exp1
const e1 = j('exp1.json'); console.log('### EXP1\n| engine | no-gesture open | a sync | b Promise.resolve | c locks.query | d 1.5 s | e 6 s | f locks.request |\n|---|---|---|---|---|---|---|---|');
for (const n of E) { const o = e1[n]; const c = m => { const rs = o.rows[m]; const ok = rs.filter(r => r.popup === 'window' && r.popupPageAppeared).length; return `${ok}/${rs.length} popup` + (rs[0].activeAtOpen === false ? ' (activation expired)' : ''); }; console.log(`| ${n} | ${o.baseline.noGesture}${o.baseline.evalWithUserGesture ? ' (eval with userGesture: ' + o.baseline.evalWithUserGesture + ')' : ''} | ${['a','b','c','d','e','f'].map(c).join(' | ')} |`); }
// exp2
const e2 = j('exp2-all.json'); const ffb = j('exp2-firefox-P4b.json'); e2.firefox.pairs['P4b COOP->non-COOP same-origin'] = ffb.firefox.pairs['P4b COOP->non-COOP same-origin'];
console.log('\n### EXP2\n| engine | pair | lock excludes across | query() shows other | BC crosses | named target reused | opener null / extra |\n|---|---|---|---|---|---|---|');
for (const n of E) for (const [k, p] of Object.entries(e2[n].pairs)) { if (p.error || p.note) { console.log(`| ${n} | ${k} | - | - | - | - | ${p.error || p.note} |`); continue; } const nm = p.named ? (p.named.reused ? 'yes' : 'no (new window)') : ('reopen same name by opener: ' + (p.reopenSameNameReusedZ ? 'reused' : 'new window')); console.log(`| ${n} | ${k} | ${p.exclusion === 'excluded' ? 'YES' : 'NO (granted)'} | ${p.querySeesOther} | ${p.bcCrosses} | ${nm} | ${p.zOpenerIsNull !== undefined ? 'zOpenerNull=' + p.zOpenerIsNull + ', open() returned ' + p.openReturn.ret + ', Z.closed seen from X=' + JSON.stringify(p.xHasZ_afterLoad).slice(0, 60) : ''} |`); }
