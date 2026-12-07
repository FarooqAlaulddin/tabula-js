// Lane 1 for recipes 1, 3 and 4: the recipe source on the memory runtime. Every test
// asserts its precondition (who leads, that a tab really froze or was cached) before
// it measures the recipe.
import type { Tabula } from '../../packages/tabula/src/index'
import { type MemoryDocument, World, createTabula } from '../../packages/tabula/src/testing'
import {
	type FeedEvent,
	type FeedMessages,
	type FeedTransport,
	startFeed,
} from './leader-connection'
import { type LogoutMessages, logoutEverywhere } from './logout-everywhere'
import { type SkewMessages, watchVersionSkew } from './version-skew'

type Messages = FeedMessages & SkewMessages & LogoutMessages
const NS = 'recipes'

interface Connection {
	doc: MemoryDocument
	cursor: number | null
	open: boolean
	onEvent: (event: FeedEvent) => void
}

/** A fake event server: records every connection and pushes events to the open ones. */
class FakeServer {
	readonly connections: Connection[] = []
	private nextId = 1
	transport(doc: MemoryDocument): FeedTransport {
		return {
			connect: (cursor, onEvent) => {
				const connection = { doc, cursor, open: true, onEvent }
				this.connections.push(connection)
				return () => {
					connection.open = false
				}
			},
		}
	}
	open(): Connection[] {
		return this.connections.filter((c) => c.open && c.doc.state !== 'dead')
	}
	emit(): FeedEvent {
		const event = { id: this.nextId++, data: `e${this.nextId - 1}` }
		for (const connection of this.open()) connection.onEvent(event)
		return event
	}
}

interface FeedTab {
	doc: MemoryDocument
	t: Tabula<Messages>
	applied: number[]
	feed: Awaited<ReturnType<typeof startFeed>>
}

async function feedTab(
	world: World,
	server: FakeServer,
	docOptions: Parameters<World['document']>[0] = {},
): Promise<FeedTab> {
	const doc = world.document(docOptions)
	const t = createTabula<Messages>({ namespace: NS, freeze: 'release-leader' }, doc)
	const applied: number[] = []
	const started = startFeed(t, {
		transport: server.transport(doc),
		apply: (event) => applied.push(event.id),
		sleep: (ms) => new Promise((resolve) => world.schedule(null, ms, resolve)),
	})
	await world.settle()
	return { doc, t, applied, feed: await started }
}

const leaderOf = (tabs: FeedTab[]) =>
	tabs.filter(
		(tab) =>
			tab.t.leader.owner().kind === 'owned' && (tab.t.leader.owner() as { self: boolean }).self,
	)

describe('recipe 1: one server connection through the leader', () => {
	it('three tabs hold one connection and every tab applies each event once (T4)', async () => {
		const world = new World({ seed: 11 })
		const server = new FakeServer()
		const tabs = [
			await feedTab(world, server),
			await feedTab(world, server),
			await feedTab(world, server),
		]
		expect(tabs.map((tab) => tab.feed.mode)).toEqual(['shared', 'shared', 'shared'])
		expect(leaderOf(tabs)).toHaveLength(1)
		expect(server.open()).toHaveLength(1)
		expect(server.open()[0]?.doc).toBe(leaderOf(tabs)[0]?.doc)
		for (let i = 0; i < 3; i++) server.emit()
		await world.settle()
		for (const tab of tabs) expect(tab.applied).toEqual([1, 2, 3])
	})

	it('closing the leader hands the connection over with the last cursor (T5)', async () => {
		const world = new World({ seed: 12 })
		const server = new FakeServer()
		const a = await feedTab(world, server)
		const b = await feedTab(world, server)
		expect(leaderOf([a, b])).toEqual([a])
		server.emit()
		server.emit()
		await world.settle()
		expect(b.applied).toEqual([1, 2])
		await a.doc.close()
		await world.settle()
		expect(a.doc.state).toBe('dead')
		expect(leaderOf([b])).toEqual([b])
		expect(server.open().map((c) => [c.doc, c.cursor])).toEqual([[b.doc, 2]])
		server.emit()
		await world.settle()
		expect(b.applied).toEqual([1, 2, 3])
	})

	it('a new leader that joined after the last event takes its cursor from a peer (T5)', async () => {
		// The Web Locks request queue is FIFO; yielding relies on it, so this world grants in order.
		const world = new World({ seed: 13, grantOrder: 'fifo' })
		const server = new FakeServer()
		const a = await feedTab(world, server)
		const b = await feedTab(world, server)
		for (let i = 0; i < 3; i++) server.emit()
		await world.settle()
		const c = await feedTab(world, server)
		expect(c.feed.cursor()).toBeNull()
		await a.doc.close()
		await world.settle()
		expect(leaderOf([b, c])).toEqual([b])
		// B yields: it stops and queues again behind C, so C leads with no cursor of its own.
		await b.feed.yieldLeadership()
		await world.settle()
		expect(leaderOf([b, c])).toEqual([c])
		const latest = server.connections.at(-1)
		expect(latest?.doc).toBe(c.doc)
		expect(latest?.cursor).toBe(3)
		expect(server.open()).toHaveLength(1)
		server.emit()
		await world.settle()
		expect(b.applied).toEqual([1, 2, 3, 4])
		expect(c.applied).toEqual([4])
	})

	it('a frozen leader under release-leader closes its connection and a peer takes over', async () => {
		const world = new World({ seed: 14 })
		const server = new FakeServer()
		const a = await feedTab(world, server)
		const b = await feedTab(world, server)
		server.emit()
		await world.settle()
		expect(leaderOf([a, b])).toEqual([a])
		a.doc.freeze()
		await world.settle()
		expect(a.doc.state).toBe('frozen')
		const open = server.open()
		expect(open.map((c) => [c.doc, c.cursor])).toEqual([[b.doc, 1]])
		server.emit()
		await world.settle()
		a.doc.resume()
		await world.settle()
		expect(a.doc.state).toBe('active')
		server.emit()
		await world.settle()
		expect(server.open()).toHaveLength(1)
		expect(a.applied).toEqual([1, 2, 3])
		expect(b.applied).toEqual([1, 2, 3])
	})

	it('without locks, query or channel each tab connects on its own (T9)', async () => {
		const world = new World({ seed: 15 })
		const server = new FakeServer()
		const a = await feedTab(world, server, { locks: false })
		const b = await feedTab(world, server, { channel: false })
		expect(a.t.capabilities()?.locks).toBe('unsupported')
		expect(b.t.capabilities()?.channel).toBe('unsupported')
		expect([a.feed.mode, b.feed.mode]).toEqual(['direct', 'direct'])
		expect(server.open()).toHaveLength(2)
		server.emit()
		await world.settle()
		expect(a.applied).toEqual([1])
		expect(b.applied).toEqual([1])
	})

	it('stop closes the connection and a peer takes over', async () => {
		const world = new World({ seed: 16 })
		const server = new FakeServer()
		const a = await feedTab(world, server)
		const b = await feedTab(world, server)
		expect(leaderOf([a, b])).toEqual([a])
		await Promise.all([a.feed.stop(), world.settle()])
		await world.settle()
		expect(server.open().map((c) => c.doc)).toEqual([b.doc])
	})
})

async function tab(world: World) {
	const doc = world.document()
	const t = createTabula<Messages>({ namespace: NS }, doc)
	await world.settle()
	expect(t.status()).toBe('active')
	return { doc, t }
}

describe('recipe 3: deploy version skew everywhere', () => {
	it('one report reaches every live tab once; a cached tab learns on restore', async () => {
		const world = new World({ seed: 31, profile: 'chrome-158' })
		let server = 'v1'
		const outdated = new Map<string, string[]>()
		const watch = (name: string, t: Tabula<Messages>) => {
			outdated.set(name, [])
			return watchVersionSkew(t, {
				build: 'v1',
				onOutdated: (version) => outdated.get(name)?.push(version),
				checkServer: async () => server,
			})
		}
		const a = await tab(world)
		const b = await tab(world)
		const c = await tab(world)
		const skewA = watch('a', a.t)
		watch('b', b.t)
		watch('c', c.t)
		await world.settle()
		expect([...outdated.values()].flat()).toEqual([])
		await c.doc.enterCache()
		expect(c.doc.state).toBe('cached')
		server = 'v2'
		skewA.report('v2')
		skewA.report('v2')
		await world.settle()
		expect(outdated.get('a')).toEqual(['v2'])
		expect(outdated.get('b')).toEqual(['v2'])
		expect(outdated.get('c')).toEqual([])
		expect(c.doc.restore()).toBe(true)
		await world.settle()
		expect(outdated.get('c')).toEqual(['v2'])
	})

	it('a tab that starts after the deploy learns at start', async () => {
		const world = new World({ seed: 32 })
		const late = await tab(world)
		const seen: string[] = []
		watchVersionSkew(late.t, {
			build: 'v1',
			onOutdated: (v) => seen.push(v),
			checkServer: async () => 'v2',
		})
		await world.settle()
		expect(seen).toEqual(['v2'])
	})
})

describe('recipe 4: logout everywhere', () => {
	it('logout reaches every other live tab once; a cached tab learns on restore', async () => {
		const world = new World({ seed: 41, profile: 'chrome-158' })
		let session = true
		const out = new Map<string, number>()
		const watch = (name: string, t: Tabula<Messages>) => {
			out.set(name, 0)
			return logoutEverywhere(t, {
				onLoggedOut: () => out.set(name, (out.get(name) ?? 0) + 1),
				checkSession: async () => session,
			})
		}
		const a = await tab(world)
		const b = await tab(world)
		const c = await tab(world)
		const logoutA = watch('a', a.t)
		watch('b', b.t)
		watch('c', c.t)
		await world.settle()
		await c.doc.enterCache()
		expect(c.doc.state).toBe('cached')
		session = false
		expect(logoutA.logout()).toBe('sent')
		await world.settle()
		expect(out.get('b')).toBe(1)
		expect(out.get('a')).toBe(0)
		expect(out.get('c')).toBe(0)
		expect(c.doc.restore()).toBe(true)
		await world.settle()
		expect(out.get('c')).toBe(1)
	})
})
