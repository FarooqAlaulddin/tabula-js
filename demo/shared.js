import { createTabula } from '@thinkly/tabula-js'

// Tabula 0.7 has no shared state: it coordinates tabs, and the app keeps its own data.
// This demo keeps a small in-memory copy per tab and tells the other tabs about every
// change over the channel. A tab that starts late asks its peers for a snapshot. The
// values are demo UI state (theme, sign-in, editor text, leader ticks), not a source of
// truth: a real app keeps those on the server.

export const NAMESPACE = 'tabula-demo'

export function createDemo() {
	const tabs = createTabula({ namespace: NAMESPACE })
	const values = new Map()
	const listeners = new Map()

	function notify(key, value, remote) {
		for (const fn of listeners.get(key) ?? []) fn(value, { remote })
	}

	const state = {
		get: (key) => values.get(key),
		set(key, value) {
			values.set(key, value)
			notify(key, value, false)
			tabs.channel.send('state:set', { key, value })
		},
		/** Sets a local default when no peer supplied the key; it is not broadcast. */
		init(key, value) {
			if (values.has(key)) return
			values.set(key, value)
			notify(key, value, false)
		},
		on(key, fn) {
			const set = listeners.get(key) ?? new Set()
			set.add(fn)
			listeners.set(key, set)
			return () => set.delete(fn)
		},
		/** Asks the other tabs for what they know and applies keys this tab has not set. */
		async sync(waitMs = 400) {
			await tabs.ready
			tabs.channel.send('state:request')
			await new Promise((resolve) => setTimeout(resolve, waitMs))
		},
	}

	tabs.channel.on('state:set', ({ key, value }) => {
		values.set(key, value)
		notify(key, value, true)
	})
	tabs.channel.on('state:request', () => {
		if (values.size > 0) tabs.channel.send('state:snapshot', { values: Object.fromEntries(values) })
	})
	tabs.channel.on('state:snapshot', ({ values: snapshot }) => {
		for (const [key, value] of Object.entries(snapshot)) {
			if (values.has(key)) continue
			values.set(key, value)
			notify(key, value, true)
		}
	})

	return { tabs, state }
}

/** Applies the signed-out overlay and theme that every page shares. */
export function wireSession(state) {
	const overlay = document.getElementById('overlay-auth')
	state.on('auth', (value) => overlay.classList.toggle('active', value === 'logged-out'))
	state.on('theme', (value) => {
		document.documentElement.dataset.theme = value || 'light'
	})
	document.getElementById('btn-login').onclick = () => state.set('auth', 'logged-in')
}

export const shortId = (id) => id.slice(0, 8)
