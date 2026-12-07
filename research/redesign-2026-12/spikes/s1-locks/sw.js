self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('message', async (e) => {
  const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  e.source.postMessage({ sourceId: e.source.id, matchAll: all.map((c) => c.id), urls: all.map((c) => c.url) });
});
