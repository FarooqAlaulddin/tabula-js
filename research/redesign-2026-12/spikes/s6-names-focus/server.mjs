// Static server for s6, 127.0.0.1:5307 ONLY.
import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
const root = new URL('./site/', import.meta.url).pathname;
const types = { '.html': 'text/html', '.js': 'text/javascript' };
createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const p = normalize(join(root, u.pathname === '/' ? 'page.html' : u.pathname));
  if (!p.startsWith(root) || !existsSync(p)) { res.writeHead(404); return res.end('nf'); }
  res.writeHead(200, { 'content-type': types[extname(p)] || 'text/plain', 'cache-control': 'no-store' });
  res.end(readFileSync(p));
}).listen(5307, '127.0.0.1', () => console.log('listening 127.0.0.1:5307'));
