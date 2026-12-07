// 127.0.0.1:5410 only. Pages: /a.html (holder), /b.html (waiter), /away.html, /o.html (opener), /popup.html, /v.html (visibility)
import { createServer } from 'node:http';
export const PORT = 5410, BASE = `http://127.0.0.1:${PORT}`;
const COMMON = `
const q = new URLSearchParams(location.search), P = q.get('p') || 'x';
const docId = Math.random().toString(36).slice(2); window.__docId = docId;
let L = []; try { L = JSON.parse(sessionStorage.getItem('L')) || []; } catch {}
window.__L = L;
const log = (ev, x) => { L.push({ t: Date.now(), ev, doc: docId, ...x }); try { sessionStorage.setItem('L', JSON.stringify(L)); } catch {} };
const NAMES = { t: 'tabula-js:v2:' + P + ':t:' + docId, leader: 'tabula-js:v1:' + P + ':leader', view: 'tabula-js:v1:' + P + ':view:x' };
window.snap = async () => { const s = await navigator.locks.query(); const f = x => ({ name: x.name.replace(/^tabula-js:v\\d:[^:]+:/, ''), mode: x.mode, clientId: x.clientId }); const mine = x => x.name.includes(':' + P + ':'); return { t: Date.now(), held: s.held.filter(mine).map(f), pending: s.pending.filter(mine).map(f) }; };
`;
const A = `<!doctype html><meta charset=utf-8><title>a</title><body>a<script>${COMMON}
// params: rel = pagehide | beforeunload | visibility | none (when to release locks + close channel)
//         feat = comma list of: locks (3 held), bc (open BroadcastChannel), pend (one pending lock request on the leader name)
const rel = q.get('rel') || 'none', feat = (q.get('feat') || 'locks,bc').split(',');
let rels = [], bc = null, released = false;
function holdAll() {
  released = false; rels = [];
  if (feat.includes('bc')) bc = new BroadcastChannel('tabula-js:v1:' + P + ':ch');
  if (feat.includes('locks')) Object.values(NAMES).forEach((n, i) => { let res; const d = new Promise(r => res = r); rels[i] = res;
    navigator.locks.request(n, async () => { log('held', { n }); await d; log('cb-end', { n }); }).then(() => log('released', { n })); });
  if (feat.includes('pend')) { const ac = new AbortController(); rels.push(() => ac.abort()); log('pending-requested'); navigator.locks.request(NAMES.leader, { signal: ac.signal }, () => { log('pending-granted'); }).catch(() => {}); }
  log('requested-all', { feat });
}
function releaseAll(why) { if (released) return; released = true; rels.forEach(r => r && r()); if (bc) bc.close(); bc = null; log('released-all', { why }); }
window.releaseAll = releaseAll; window.holdAll = holdAll;
log('load', { vis: document.visibilityState });
holdAll();
addEventListener('pagehide', e => { log('pagehide', { persisted: e.persisted }); if (rel === 'pagehide') releaseAll('pagehide'); });
addEventListener('beforeunload', () => { log('beforeunload'); if (rel === 'beforeunload') releaseAll('beforeunload'); });
document.addEventListener('visibilitychange', () => { log('vis', { v: document.visibilityState }); if (rel === 'visibility' && document.visibilityState === 'hidden') releaseAll('visibility'); });
addEventListener('pageshow', e => { log('pageshow', { persisted: e.persisted });
  if (e.persisted) { window.snap().then(s => { log('query-on-pageshow', { snap: s }); if (rel !== 'none') holdAll(); }); } });
</script>`;
const B = `<!doctype html><meta charset=utf-8><title>b</title><body>b<script>${COMMON}
log('load', { vis: document.visibilityState });
log('requested');
navigator.locks.request(NAMES.leader, () => { log('granted'); return new Promise(() => {}); });
</script>`;
const V = `<!doctype html><meta charset=utf-8><title>v</title><body>v<script>${COMMON}
log('load', { vis: document.visibilityState, hidden: document.hidden });
document.addEventListener('visibilitychange', () => log('vis', { v: document.visibilityState, hidden: document.hidden }));
addEventListener('focus', () => log('focus')); addEventListener('blur', () => log('blur'));
document.addEventListener('freeze', () => log('freeze')); document.addEventListener('resume', () => log('resume'));
const T = []; window.__T = T; setInterval(() => T.push(Date.now()), 50);
</script>`;
export function start() {
  const srv = createServer((req, res) => {
    const u = new URL(req.url, BASE); res.setHeader('content-type', 'text/html'); res.setHeader('cache-control', 'no-store');
    // NB: no-store is deliberately NOT sent on a.html (it would disable bfcache in some engines)
    if (u.pathname === '/a.html') { res.removeHeader('cache-control'); return res.end(A); }
    if (u.pathname === '/b.html') return res.end(B);
    if (u.pathname === '/v.html') return res.end(V);
    if (u.pathname === '/away.html') { res.removeHeader('cache-control'); return res.end('<!doctype html><title>away</title>away'); }
    if (u.pathname === '/o.html') return res.end('<!doctype html><title>opener</title>opener');
    if (u.pathname === '/popup.html') return res.end('<!doctype html><title>popup</title>popup');
    res.statusCode = 404; res.end('nf');
  });
  return new Promise(r => srv.listen(PORT, '127.0.0.1', () => r(srv)));
}
