setInterval(() => {}, 20) // heartbeat so Debugger.pause takes effect quickly
window.H = {
	sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
	async cid() {
		const n = 'cid:' + Math.random()
		return navigator.locks.request(n, async () => (await navigator.locks.query()).held.find((l) => l.name === n).clientId)
	},
	// hold a lock forever; resolves when granted
	hold(name, mode) {
		return new Promise((g) => { navigator.locks.request(name, { mode: mode || 'exclusive' }, () => { g(Date.now()); return new Promise(() => {}) }).catch(() => {}) })
	},
	// watcher: request, record grant, release at once (or after holdMs)
	watch(name, mode, holdMs) {
		const w = (window.__w = window.__w || {})
		w.grantedAt = null; w.requestedAt = Date.now()
		navigator.locks.request(name, { mode: mode || 'exclusive' }, () => { w.grantedAt = Date.now(); if (holdMs) return new Promise((r) => setTimeout(r, holdMs)) }).catch(() => {})
	},
	async snap() { const s = await navigator.locks.query(); return { held: (s.held || []).map((l) => [l.name, l.clientId, l.mode]), pending: (s.pending || []).map((l) => [l.name, l.clientId, l.mode]) } },
}
