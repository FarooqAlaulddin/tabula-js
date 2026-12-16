import { readFileSync, writeFileSync } from 'node:fs';
const which = process.argv[2];
const o = JSON.parse(readFileSync(new URL(`./out/${which}.json`, import.meta.url)));
const t0 = o.t0, m5 = t0 + 5 * 60000;
const q = (a, p) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)]; };
const rows = [];
for (const r of ['H1', 'H2', 'H3', 'H4']) {
  const d = o.data[r]; if (!d) continue;
  const tk = d.ticks.filter(t => t >= t0);
  let g1 = 0, g2 = 0, over = 0, n = 0, overList = [];
  for (let i = 1; i < tk.length; i++) { const g = tk[i] - tk[i - 1]; if (g > 15000) { over++; overList.push(g); } if (tk[i] < m5) g1 = Math.max(g1, g); else g2 = Math.max(g2, g); }
  const lat = d.lat.filter(x => x[2] >= m5).map(x => x[2] - x[1]);
  const latAll = d.lat.map(x => x[2] - x[1]);
  const visSet = [...new Set(d.vis.map(v => v[1]))];
  rows.push({ page: r, ticks: tk.length, maxGap0to5_s: +(g1 / 1000).toFixed(3), maxGap5to8_s: +(g2 / 1000).toFixed(3), gapsOver15s: over, overList, msgs5to8: lat.length, p50: q(lat, .5), p95: q(lat, .95), max: lat.length ? Math.max(...lat) : null, msgsAll: latAll.length, allMax: latAll.length ? Math.max(...latAll) : null, visStates: visSet.join(','), lockGranted: d.lockGranted, lockPending: d.lockPending });
}
console.log(JSON.stringify({ posted: o.data.F?.posted, Fvis: o.data.F?.vis.map(v=>v[1]).join(','), rows }, null, 1));
