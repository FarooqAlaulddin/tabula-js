import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = dirname(fileURLToPath(import.meta.url));
const types = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json' };
http.createServer(async (req, res) => {
  const p = new URL(req.url, 'http://x').pathname;
  const f = p === '/' ? '/blank.html' : p;
  if (f.includes('..') || !['.html', '.js'].includes(extname(f))) { res.writeHead(404); return res.end(); }
  try {
    const b = await readFile(join(root, f));
    res.writeHead(200, { 'content-type': types[extname(f)] + '; charset=utf-8', 'cache-control': 'no-store', 'service-worker-allowed': '/' });
    res.end(b);
  } catch { res.writeHead(404); res.end(); }
}).listen(5301, () => console.log('listening 5301'));
