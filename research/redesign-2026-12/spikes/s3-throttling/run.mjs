// usage: node run.mjs <chrome|firefox|webkit> [minutes=8]
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
const require = createRequire('/Users/fsa/Projects/tabula-js/package.json');
const pw = require('@playwright/test');
const which = process.argv[2] || 'chrome';
const minutes = Number(process.argv[3] || 8);
const BASE = 'http://127.0.0.1:5313';
const REMOVE = ['--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'];
const launchOpts = { headless: true };
let type = pw.chromium;
if (which === 'chrome') { launchOpts.channel = 'chrome'; launchOpts.ignoreDefaultArgs = REMOVE; }
if (which === 'firefox') type = pw.firefox;
if (which === 'webkit') type = pw.webkit;
const browser = await type.launch(launchOpts);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const version = browser.version();
let ua = null; let method = 'F opened as new page in same window/context, bringToFront';
const out = { which, version, removedArgs: which === 'chrome' ? REMOVE : [], startedAt: Date.now(), minutes };
try {
  const ctx = await browser.newContext();
  const roles = ['H1', 'H2', 'H3', 'H4'];
  const H = {};
  for (const r of roles) { H[r] = await ctx.newPage(); await H[r].goto(`${BASE}/h.html?role=${r}`); await sleep(300); }
  const F = await ctx.newPage();
  await F.goto(`${BASE}/f.html`); await F.bringToFront();
  const t0 = Date.now(); out.t0 = t0;
  ua = await F.evaluate(() => navigator.userAgent); out.userAgent = ua;
  await sleep(20000);
  out.earlyVis = {};
  for (const r of roles) out.earlyVis[r] = await H[r].evaluate(() => document.visibilityState);
  out.earlyVis.F = await F.evaluate(() => document.visibilityState);
  console.log('early visibility', JSON.stringify(out.earlyVis));
  if (process.env.ABORT_IF_VISIBLE && roles.some(r => out.earlyVis[r] !== 'hidden')) throw new Error('not hidden');
  const remain = t0 + minutes * 60000 - Date.now();
  await sleep(remain);
  out.tEnd = Date.now();
  out.data = {};
  for (const r of roles) out.data[r] = await H[r].evaluate(() => window.__d);
  out.data.F = await F.evaluate(() => window.__d);
} catch (e) { out.error = String(e); console.error(e); }
finally { await browser.close(); }
out.method = method;
writeFileSync(new URL(`./out/${which}.json`, import.meta.url), JSON.stringify(out));
console.log('done', which, out.version, out.error || '');
