import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), 'pages')
let log = []
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8' }
http.createServer((req, res) => {
	const u = new URL(req.url, 'http://x')
	const now = Date.now()
	if (u.pathname === '/slow') {
		log.push({ ev: 'arrive', path: 'slow', id: u.searchParams.get('id'), at: now })
		setTimeout(() => { log.push({ ev: 'respond', path: 'slow', id: u.searchParams.get('id'), at: Date.now() }); res.writeHead(200, { 'cache-control': 'no-store' }); res.end('ok') }, 3000)
		return
	}
	if (u.pathname === '/effect') { log.push({ ev: 'arrive', path: 'effect', id: u.searchParams.get('id'), n: u.searchParams.get('n'), at: now }); res.writeHead(200, { 'cache-control': 'no-store' }); return res.end('ok') }
	if (u.pathname === '/log') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(log)) }
	if (u.pathname === '/reset') { log = []; res.writeHead(200); return res.end('ok') }
	const f = path.join(root, path.normalize(u.pathname))
	if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end('nf') }
	res.writeHead(200, { 'content-type': types[path.extname(f)] || 'text/plain', 'cache-control': 'no-store' })
	res.end(fs.readFileSync(f))
}).listen(5304, '127.0.0.1', () => console.log('listening 127.0.0.1:5304'))
