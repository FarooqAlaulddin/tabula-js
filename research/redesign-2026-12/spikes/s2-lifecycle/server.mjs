import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), 'pages')
http.createServer((req, res) => {
	const u = new URL(req.url, 'http://x')
	const f = path.join(root, path.normalize(u.pathname === '/' ? '/index.html' : u.pathname))
	if (!f.startsWith(root) || !fs.existsSync(f)) { res.writeHead(404); return res.end('nf') }
	res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
	res.end(fs.readFileSync(f))
}).listen(5302, 'localhost', () => console.log('listening 5302'))
