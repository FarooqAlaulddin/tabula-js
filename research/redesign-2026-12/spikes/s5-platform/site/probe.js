window.__probe = async function () {
  const r = { origin: String(self.origin), isSecureContext: self.isSecureContext, hasLocks: typeof navigator.locks !== 'undefined' && navigator.locks !== null, hasBC: typeof BroadcastChannel };
  if (r.hasLocks) {
    try { const s = await navigator.locks.query(); r.query = 'ok held=' + s.held.length; } catch (e) { r.query = 'throws ' + e.name; }
    try { r.request = await navigator.locks.request('probe-x', { ifAvailable: true }, l => 'granted=' + (l !== null)); } catch (e) { r.request = 'throws ' + e.name; }
  }
  try { const b = new BroadcastChannel('probe'); b.close(); r.bcCtor = 'ok'; } catch (e) { r.bcCtor = 'throws ' + e.name; }
  return r;
};
