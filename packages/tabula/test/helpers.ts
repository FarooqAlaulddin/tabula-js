import { type Tabula, type TabulaOptions, createTabulaOn } from '../src/core'
import { type DocumentOptions, type MemoryDocument, World, type WorldOptions } from '../src/testing'
import { createTabula } from '../src/testing'

export const NS = 'app'

export interface Tab {
	doc: MemoryDocument
	t: Tabula<any, any>
}

export const newWorld = (options: WorldOptions = {}) => new World(options)

/** A document with a Tabula instance, not yet settled. */
export function mount(
	world: World,
	options: Partial<TabulaOptions> = {},
	docOptions: DocumentOptions = {},
): Tab {
	const doc = world.document(docOptions)
	return { doc, t: createTabula({ namespace: NS, ...options }, doc) }
}

export async function mountActive(
	world: World,
	options: Partial<TabulaOptions> = {},
	docOptions: DocumentOptions = {},
): Promise<Tab> {
	const tab = mount(world, options, docOptions)
	await world.settle()
	return tab
}

export const settle = (world: World, ms = 5000) => world.settle(ms)

export const leaderName = (ns = NS) => `tabula-js:v1:${encodeURIComponent(ns)}:leader`
export const roleName = (role: string, ns = NS) =>
	`tabula-js:v1:${encodeURIComponent(ns)}:view:${encodeURIComponent(role)}`
export const memberName = (id: string, ns = NS) =>
	`tabula-js:v2:${encodeURIComponent(ns)}:t:${encodeURIComponent(id)}`

/** Held exclusive locks of one name: the document of each holder. */
export const holders = (world: World, name: string) =>
	world.lockTable().filter((l) => l.name === name && l.held && l.mode === 'exclusive')
export const pendingOn = (world: World, name: string) =>
	world.lockTable().filter((l) => l.name === name && !l.held)
export const locksOf = (world: World, doc: MemoryDocument) =>
	world.lockTable().filter((l) => l.doc === doc && l.name.startsWith('tabula-js:'))

/** Every `tabula-js:` lock of live documents is accounted for: none of a dead/destroyed doc. */
export const tabulaLocks = (world: World) =>
	world.lockTable().filter((l) => l.name.startsWith('tabula-js:'))

/** Calls an async API and runs the world until it has settled. */
export async function run<T>(world: World, start: () => Promise<T>, ms = 5000): Promise<T> {
	const promise = start()
	await world.settle(ms)
	return promise
}

export async function claim(world: World, t: Tabula<any, any>, role: string) {
	return run(world, () => t.roles.claim(role))
}

export async function claimed(world: World, t: Tabula<any, any>, role: string) {
	const r = await claim(world, t, role)
	if (r.status !== 'claimed') throw new Error(`claim ${role}: ${r.status}`)
	return r.handle
}

export function statuses(t: Tabula<any, any>): string[] {
	const seen: string[] = []
	t.on('status', (s) => seen.push(s))
	return seen
}

/** Asserts a TabulaError code synchronously. */
export function codeOf(fn: () => unknown): string | undefined {
	try {
		fn()
	} catch (error) {
		return (error as { code?: string }).code
	}
	return undefined
}

/** A raw channel port on the namespace channel, for hostile or observing peers. */
export function rawPort(doc: MemoryDocument, ns = NS) {
	const port = doc.runtime.channel(`tabula-js:v2:${ns}`)
	if (!port) throw new Error('no channel')
	const seen: any[] = []
	port.onmessage = (data) => seen.push(data)
	return { port, seen }
}

/** A raw lock holder, standing for a 0.5 tab or any other client of the lock names. */
export function rawHold(doc: MemoryDocument, name: string) {
	let release!: () => void
	const gate = new Promise<void>((resolve) => {
		release = resolve
	})
	const locks = doc.runtime.locks as NonNullable<MemoryDocument['runtime']['locks']>
	const done = locks.request(name, {}, () => gate)
	return { release, done }
}

export const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

/** A tab whose runtime reports which lock callbacks are currently granted (callback running). */
export function tracked(
	world: World,
	options: Partial<TabulaOptions> = {},
	docOptions: DocumentOptions = {},
) {
	const doc = world.document(docOptions)
	const held = new Set<string>()
	const base = doc.runtime
	const baseLocks = base.locks as NonNullable<typeof base.locks>
	const runtime = {
		...base,
		locks: {
			query: () => baseLocks.query(),
			request: (name: string, opts: any, cb: (lock: { name: string } | null) => unknown) =>
				baseLocks.request(name, opts, (lock) => {
					if (!lock) return cb(lock)
					held.add(name)
					return Promise.resolve(cb(lock)).finally(() => held.delete(name))
				}),
		},
	}
	const t = createTabulaOn(runtime, { namespace: NS, ...options })
	return { doc, t, held }
}

/** A runtime whose queries can be held back (the table is captured at call time). */
export function gatedQuery(doc: MemoryDocument) {
	const base = doc.runtime.locks as NonNullable<typeof doc.runtime.locks>
	const gate = { on: false, calls: 0, pending: [] as Array<() => void>, release: () => {} }
	gate.release = () => {
		for (const fn of gate.pending.splice(0)) fn()
	}
	const runtime = {
		...doc.runtime,
		locks: {
			request: base.request,
			query: () => {
				gate.calls++
				const p = base.query()
				if (!gate.on) return p
				return p.then(
					(table) => new Promise<typeof table>((res) => gate.pending.push(() => res(table))),
				)
			},
		},
	}
	return { runtime, gate }
}

export const ownerOf = (t: Tabula<any, any>) => ({
	kind: 'owned',
	self: false,
	epochId: t.epochId(),
})
export const ids = (t: Tabula<any, any>) =>
	t.members
		.list()
		?.map((m) => m.epochId)
		.sort()

/** Makes window.open create a document with its own Tabula; the child claims `role` once active. */
export function popups(
	world: World,
	role: string | null,
	{ token = true, namespace = NS }: { token?: boolean; namespace?: string } = {},
) {
	const children: Array<Tab & { claim: Promise<any> | null; handle: any }> = []
	world.onOpen = (url) => {
		const doc = world.document({ url: token ? url : 'https://app.test/' })
		const t = createTabula({ namespace }, doc)
		const child = { doc, t, claim: null as Promise<any> | null, handle: null as any }
		children.push(child)
		if (role !== null)
			child.claim = t.ready
				.then(() => t.roles.claim(role))
				.then((r) => {
					if (r.status === 'claimed') child.handle = r.handle
					return r
				})
		return doc
	}
	return children
}

/** Runtime of a document with window.open and channel posts observed. */
export function spied(doc: MemoryDocument) {
	const opened: Array<{ url: string; target: string; features?: string }> = []
	const posts: any[] = []
	const base = doc.runtime
	const runtime = {
		...base,
		open: (url: string, target: string, features?: string) => {
			opened.push({ url, target, features })
			return base.open(url, target, features)
		},
		channel: (name: string) => {
			const real = base.channel(name)
			if (!real) return real
			const post = real.post.bind(real)
			real.post = (m: unknown) => {
				posts.push(m)
				post(m)
			}
			return real
		},
	}
	return { runtime, opened, posts }
}
