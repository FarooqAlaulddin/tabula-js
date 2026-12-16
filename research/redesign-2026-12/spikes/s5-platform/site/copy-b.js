(function () {
  const key = Symbol.for('tabula.registry'), g = globalThis, ns = 'app';
  const reg = g[key] || (g[key] = new Map());
  const me = document.currentScript.src.split('/').pop();
  (window.__copies = window.__copies || []);
  const prior = reg.get(ns);
  if (prior) { window.__copies.push({ me, status: 'duplicate-detected', prior: prior.me }); return; }
  const docId = crypto.randomUUID();
  reg.set(ns, { me, docId });
  navigator.locks.request('tabula:doc:' + docId, () => new Promise(() => {}));
  window.__copies.push({ me, status: 'registered', docId });
})();
