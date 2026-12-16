self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(clients.claim()));
self.addEventListener('message', e => e.waitUntil((async () => {
  const src = e.source; let res = {};
  try {
    const all = await clients.matchAll({ type: 'window', includeUncontrolled: true });
    res.seen = all.map(c => c.url.split('?')[1] + ':' + c.visibilityState + ':' + c.focused);
    const t = all.find(c => c.url.includes('id=' + e.data.target));
    if (!t) res.err = 'target client not found';
    else { try { const w = await t.focus(); res.ok = true; res.after = { visibilityState: w.visibilityState, focused: w.focused }; } catch (err) { res.err = String(err); } }
  } catch (err) { res.err = 'matchAll: ' + err; }
  src.postMessage(res);
})()));
