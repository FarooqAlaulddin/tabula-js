import { createTabula } from '@thinkly/tabula-js'

export interface DrawingState {
	elements: unknown[]
	theme: 'light' | 'dark'
}

type Key = keyof DrawingState

interface Messages {
	'state:set': { key: Key; value: unknown }
	'state:request': undefined
	'state:snapshot': { values: Partial<DrawingState> }
}

// Tabula 0.7 has no shared state: it coordinates tabs, and the app keeps its own data.
// Each tab keeps a copy of the scene and theme and tells the other tabs about every
// change over the channel. A tab that starts late asks its peers for a snapshot.
export const tabs = createTabula<Messages>({ namespace: 'excalidraw-tabula' })

const values: Partial<DrawingState> = {}
const listeners = new Map<Key, Set<() => void>>()

function notify(key: Key) {
	for (const fn of listeners.get(key) ?? []) fn()
}

export const store = {
	get<K extends Key>(key: K): DrawingState[K] | undefined {
		return values[key]
	},
	set<K extends Key>(key: K, value: DrawingState[K]) {
		values[key] = value
		notify(key)
		tabs.channel.send('state:set', { key, value })
	},
	/** Subscribes to a key; the listener runs on local and remote changes. */
	on(key: Key, fn: (value: unknown) => void) {
		const wrapped = () => fn(values[key])
		const set = listeners.get(key) ?? new Set()
		set.add(wrapped)
		listeners.set(key, set)
		return () => {
			set.delete(wrapped)
		}
	},
	/** Asks the other tabs for what they know and applies the keys this tab lacks. */
	async sync(waitMs = 400) {
		await tabs.ready
		tabs.channel.send('state:request')
		await new Promise((resolve) => setTimeout(resolve, waitMs))
	},
}

tabs.channel.on('state:set', ({ key, value }) => {
	;(values as Record<string, unknown>)[key] = value
	notify(key)
})
tabs.channel.on('state:request', () => {
	if (Object.keys(values).length > 0) tabs.channel.send('state:snapshot', { values })
})
tabs.channel.on('state:snapshot', ({ values: snapshot }) => {
	for (const key of Object.keys(snapshot) as Key[]) {
		if (values[key] !== undefined) continue
		;(values as Record<string, unknown>)[key] = snapshot[key]
		notify(key)
	}
})
