// Lane 5 page: the lane 3 harness plus a visible panel, for checks done with a real mouse,
// a real notification or an installed app window. The panel shows the instance's state in
// large text, so a screenshot or the accessibility tree reads it.
// /l5.html?ns=<namespace>[&role=editor][&leader=1]
import { deflateSync } from 'node:zlib'

const page = `<!doctype html>
<html>
	<head>
		<meta charset="utf-8" />
		<title>lane5</title>
		<link rel="manifest" href="/manifest.json" />
		<style>
			body { font: 20px -apple-system, sans-serif; margin: 110px 20px 20px; }
			button { font-size: 20px; margin: 6px 10px 6px 0; padding: 10px 16px; }
			pre { font-size: 22px; line-height: 1.4; }
		</style>
	</head>
	<body>
		<script src="/harness.js"></script>
		<script src="/l5.js"></script>
	</body>
</html>`

const script = `(() => {
	const p = new URLSearchParams(location.search)
	const ns = p.get('ns') || 'l5'
	const role = p.get('role') || 'editor'
	const short = (o) => (o && o.kind === 'owned' ? o.epochId.slice(0, 6) + (o.self ? ' (this tab)' : '') : o ? o.kind : 'none')
	const target = 'l5.html?ns=' + encodeURIComponent(ns) + '&auto=' + encodeURIComponent(role)
	const ui = document.createElement('div')
	const add = (id, label, fn) => {
		const b = document.createElement('button')
		b.id = id
		b.textContent = label
		b.addEventListener('click', fn)
		ui.append(b)
	}
	const pre = document.createElement('pre')
	pre.id = 'status'
	document.body.append(ui, pre)
	if (!p.get('auto')) {
		l3.create({ namespace: ns })
		l3.ready().then(() => {
			if (p.get('leader')) l3.runLeader()
			l3.configureOpen(role, target, 10000)
		})
		add('open-later', 'open in 7 s (no click)', () => {
			l3.configureOpen(role, target, 10000)
			l3.openAfter(7000)
		})
		add('notify', 'notify, open on click', async () => {
			const permission = await Notification.requestPermission()
			window.__notify = permission
			if (permission !== 'granted') return
			const n = new Notification('Tabula lane 5', { body: 'Click to open the ' + role + ' window', requireInteraction: true })
			n.onclick = () => {
				window.__notifyClick = Date.now()
				l3.configureOpen(role, target, 10000)
				l3.open()
			}
		})
	}
	setInterval(() => {
		const s = l3.state(role)
		document.title = 'lane5 ' + (s.epochId ? s.epochId.slice(0, 6) : '')
		pre.textContent = [
			'namespace ' + ns,
			'this tab  ' + (s.epochId ? s.epochId.slice(0, 6) : 'none') + '  ' + s.status,
			'leader    ' + short(s.leaderOwner),
			'members   ' + (s.members ? s.members.length : 'unknown'),
			role.padEnd(10) + short(s.roleOwners[role]),
			'open      ' + (typeof s.open === 'object' && s.open ? s.open.status : s.open),
			'notify    ' + (window.__notify || '-') + (window.__notifyClick ? ' clicked' : ''),
			'focus     ' + s.hasFocus + '  ' + s.hidden,
		].join('\\n')
	}, 300)
})()`

/** A solid 192x192 PNG, so Chrome treats the page as installable. */
function icon() {
	const size = 192
	const crcTable = Array.from({ length: 256 }, (_, n) => {
		let c = n
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
		return c >>> 0
	})
	const crc = (buf) => {
		let c = 0xffffffff
		for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8)
		return (c ^ 0xffffffff) >>> 0
	}
	const chunk = (type, data) => {
		const len = Buffer.alloc(4)
		len.writeUInt32BE(data.length)
		const body = Buffer.concat([Buffer.from(type), data])
		const sum = Buffer.alloc(4)
		sum.writeUInt32BE(crc(body))
		return Buffer.concat([len, body, sum])
	}
	const header = Buffer.alloc(13)
	header.writeUInt32BE(size, 0)
	header.writeUInt32BE(size, 4)
	header[8] = 8
	header[9] = 2
	const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(size * 3, Buffer.from([40, 90, 200]))])
	const raw = Buffer.concat(Array.from({ length: size }, () => row))
	return Buffer.concat([
		Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		chunk('IHDR', header),
		chunk('IDAT', deflateSync(raw)),
		chunk('IEND', Buffer.alloc(0)),
	])
}

export const routes = {
	'/l5.html': { type: 'text/html', body: page },
	'/l5.js': { type: 'text/javascript', body: script },
	'/manifest.json': {
		type: 'application/manifest+json',
		body: JSON.stringify({
			name: 'Tabula lane 5',
			short_name: 'Tabula l5',
			id: '/l5.html',
			start_url: '/l5.html?ns=l5-pwa',
			display: 'standalone',
			icons: [{ src: '/icon.png', sizes: '192x192', type: 'image/png' }],
		}),
	},
	'/icon.png': { type: 'image/png', body: icon() },
}
