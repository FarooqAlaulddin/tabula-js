window.__rel = {}; window.__g = {}; window.__res = {};
window.H = {
  hold(name, opts = {}) {
    return new Promise((resolve) => {
      const p = navigator.locks.request(name, opts, () => new Promise((rel) => {
        window.__rel[name] = rel; window.__g[name] = Date.now(); resolve(true);
      }));
      p.then(() => { window.__res[name] = 'released'; }, (e) => { window.__res[name] = e.name; resolve(false); });
    });
  },
  wait(name, opts = {}) {
    const p = navigator.locks.request(name, opts, () => new Promise((rel) => {
      window.__rel[name] = rel; window.__g[name] = Date.now();
    }));
    p.then(() => { window.__res[name] = 'released'; }, (e) => { window.__res[name] = e.name; });
  },
  release(name) { window.__rel[name] && window.__rel[name](); },
};
