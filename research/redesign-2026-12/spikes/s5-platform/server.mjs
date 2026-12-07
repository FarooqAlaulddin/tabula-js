// Static server for s5. 127.0.0.1:5305 always; optional LAN bind on 5306 (LAN_IP env) for the insecure-origin check.
// ?coop=1 adds Cross-Origin-Opener-Policy: same-origin.
import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
const root = new URL('./site/', import.meta.url).pathname;
const types = { '.html': 'text/html', '.js': 'text/javascript' };
const handler = (req, res) => {
  const u = new URL(req.url, 'http://x');
  const p = normalize(join(root, u.pathname === '/' ? 'blank.html' : u.pathname));
  if (!p.startsWith(root) || !existsSync(p)) { res.writeHead(404); return res.end('nf'); }
  const h = { 'content-type': types[extname(p)] || 'text/plain', 'cache-control': 'no-store' };
  if (u.searchParams.get('coop') === '1') h['cross-origin-opener-policy'] = 'same-origin';
  res.writeHead(200, h); res.end(readFileSync(p));
};
createServer(handler).listen(5305, '127.0.0.1', () => console.log('listening 127.0.0.1:5305'));
if (process.env.LAN_IP) createServer(handler).listen(5306, process.env.LAN_IP, () => console.log('listening ' + process.env.LAN_IP + ':5306'));
else createServer(handler).listen(5306, '127.0.0.1', () => console.log('listening 127.0.0.1:5306'));
