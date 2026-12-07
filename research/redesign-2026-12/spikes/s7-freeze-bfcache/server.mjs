// 127.0.0.1:5308 only. One page, behaviour chosen by ?role=...&p=<trial prefix>
import { createServer } from 'node:http';
export const PORT = 5308, BASE = `http://127.0.0.1:${PORT}`;
const PAGE = `<!doctype html><meta charset=utf-8><title>s7</title><body>s7<script>
const q = new URLSearchParams(location.search), role = q.get('role'), P = q.get('p') || '', ctl = q.get('ctl') === '1';
let L = [];
if (role === 'bfA') { try { L = JSON.parse(sessionStorage.getItem('L')) || []; } catch {} }
const T = []; window.__L = L; window.__T = T;
const log = (ev, x) => { L.push({ t: Date.now(), ev, ...x }); if (role === 'bfA') try { sessionStorage.setItem('L', JSON.stringify(L)); } catch {} };
log('load', { vis: document.visibilityState });
document.addEventListener('freeze', () => log('freeze'));
document.addEventListener('resume', () => log('resume'));
document.addEventListener('visibilitychange', () => log('vis', { v: document.visibilityState }));
const hold = (name, onGrant) => navigator.locks.request(name, () => { log('held', { name }); onGrant && onGrant(); return new Promise(r => hold.rel[name] = r); });
hold.rel = {};
if (role === 'hold') {            // X1A tab A
  setInterval(() => T.push(Date.now()), 50);
  let res; const d = new Promise(r => res = r); const bc = new BroadcastChannel('x1a' + P);
  navigator.locks.request(P + 'l', async () => { log('held'); await d; log('cb-end'); }).then(() => { log('request-then'); bc.postMessage({ sent: Date.now() }); log('posted'); });
  document.addEventListener('freeze', () => { res(); log('resolved-in-freeze'); });
}
if (role === 'wait') {            // X1A tab B
  const bc = new BroadcastChannel('x1a' + P); bc.onmessage = e => log('nudge', { sent: e.data.sent });
  log('requested'); navigator.locks.request(P + 'l', () => { log('granted'); return new Promise(() => {}); });
}
if (role === 'bfA') {
  let bc = null; const names = ['t/id1', 'l', 'r/x'].map(n => P + n); let rels = [];
  const holdAll = () => { rels = []; bc = new BroadcastChannel('bf' + P); names.forEach((n, i) => navigator.locks.request(n, () => { log('held', { n }); return new Promise(r => rels[i] = r); }).then(() => log('released', { n }))); log('requested-all'); };
  if (!L.some(e => e.ev === 'requested-all')) holdAll();
  addEventListener('pagehide', e => { log('pagehide', { persisted: e.persisted }); if (e.persisted && !ctl) { rels.forEach(r => r && r()); bc.close(); bc = null; log('pagehide-released'); } });
  addEventListener('pageshow', e => { log('pageshow', { persisted: e.persisted }); if (e.persisted && !ctl) { holdAll(); } });
}
if (role === 'bfB') { log('requested'); navigator.locks.request(P + 'r/x', () => { log('granted'); return new Promise(() => {}); }); }
if (role === 'x2b') { navigator.locks.request(P + 't/B', () => { log('held'); return new Promise(() => {}); }); }
if (role === 'x2w') {             // watcher tabs A and C
  const me = q.get('me'); setInterval(() => T.push(Date.now()), 50);
  navigator.locks.request(P + 'self/' + me, () => { log('self-held'); return new Promise(() => {}); });
  const bc = new BroadcastChannel('x2' + P); bc.onmessage = e => log('nudge', { seq: e.data.seq, sent: e.data.sent });
  log('watch-requested'); navigator.locks.request(P + 't/B', { mode: 'shared' }, () => { log('watch-granted'); });
}
if (role === 'x2d') {
  window.snap = async () => { const s = await navigator.locks.query(); return { t: Date.now(), held: s.held.filter(x => x.name.startsWith(P)).map(x => ({ n: x.name.slice(P.length), m: x.mode, c: x.clientId })), pending: s.pending.filter(x => x.name.startsWith(P)).map(x => ({ n: x.name.slice(P.length), m: x.mode, c: x.clientId })) }; };
  window.nudge = async (n, gap) => { const bc = new BroadcastChannel('x2' + P); for (let i = 1; i <= n; i++) { bc.postMessage({ seq: i, sent: Date.now() }); await new Promise(r => setTimeout(r, gap)); } return Date.now(); };
}
</script>`;
export function start() {
  const srv = createServer((req, res) => {
    const u = new URL(req.url, BASE);
    res.setHeader('content-type', 'text/html');
    if (u.pathname === '/away.html') return res.end('<!doctype html><title>away</title>away');
    res.end(PAGE);
  });
  return new Promise(r => srv.listen(PORT, '127.0.0.1', () => r(srv)));
}
