import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = dirname(fileURLToPath(import.meta.url));
http.createServer(async (req, res) => {
  const p = new URL(req.url, 'http://x').pathname;
  if (!['/h.html', '/f.html'].includes(p)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  res.end(await readFile(join(root, p)));
}).listen(5313, '127.0.0.1', () => console.log('listening 5313'));
