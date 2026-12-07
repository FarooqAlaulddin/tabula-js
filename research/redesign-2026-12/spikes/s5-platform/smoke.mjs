import { makeDriver, BASE } from './lib.mjs';
for (const n of ['real-chrome','chromium','firefox','webkit']) {
  const d = await makeDriver(n); const c = await d.newContext('default'); const p = await d.newPage(c, BASE + '/plain.html');
  console.log(n, d.version, await d.ev(p, 'navigator.userAgent + " " + !!navigator.locks'), await d.pages()); await d.close();
}
