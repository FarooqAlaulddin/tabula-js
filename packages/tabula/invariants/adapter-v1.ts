import { type Tabula, TabulaError, createTabulaOn } from '../src/core'
import type { Port, Runtime } from '../src/runtime'
import { type MemoryDocument, World, createTabula } from '../src/testing'
import type { Adapter, ClaimOutcome, OpenOutcome, OpenTracker, Peer, TabOptions } from './adapter'

const NS = 'app'
const code = (error: unknown) =>
	error instanceof TabulaError ? error.code : error instanceof Error ? error.message : String(error)

interface Hooks {
	faulty: boolean
	faults: number
	opened: Array<{ url: string }>
}

/** The document's runtime with a channel that can be made to fail and a window.open recorder. */
function wrapRuntime(doc: MemoryDocument, hooks: Hooks): Runtime {
	const base = doc.runtime
	return {
		...base,
		channel(name: string): Port | null {
			const real = base.channel(name)
			if (!real) return real
			const post = real.post.bind(real)
			real.post = (message: unknown) => {
				if (hooks.faulty) {
					hooks.faults++
					throw new Error('channel post failed')
				}
				post(message)
			}
			return real
		},
		open(url: string, target: string, features?: string) {
			hooks.opened.push({ url })
			return base.open(url, target, features)
		},
	}
}

class V1Peer implements Peer {
	readonly hooks: Hooks = { faulty: false, faults: 0, opened: [] }
	readonly t: Tabula<any, any>
	private registered = false

	constructor(
		readonly adapter: V1Adapter,
		readonly doc: MemoryDocument,
		readonly namespace: string,
		options: TabOptions,
		runtime?: Runtime,
	) {
		this.t = createTabulaOn(runtime ?? wrapRuntime(doc, this.hooks), {
			namespace,
			freeze: options.freeze,
		})
		if (options.throwingListeners) {
			const boom = () => {
				throw new Error('app listener failure')
			}
			this.t.members.on('change', boom)
			this.t.leader.on('change', boom)
		}
	}

	get world() {
		return this.adapter.world
	}
	id() {
		return this.t.epochId() ?? ''
	}
	members() {
		return this.t.members.list()?.map((m) => m.epochId) ?? null
	}
	hide() {
		this.doc.setHidden(true)
	}
	isHidden() {
		return this.doc.hidden
	}
	joinLeaderElection() {
		if (this.registered) return
		this.registered = true
		this.t.leader.run(() => new Promise(() => {}))
	}
	isLeader() {
		const owner = this.t.leader.owner()
		return owner.kind === 'owned' && owner.self
	}
	leaderId() {
		const owner = this.t.leader.owner()
		return owner.kind === 'owned' ? owner.epochId : null
	}
	async claim(role: string): Promise<ClaimOutcome> {
		const pending = this.t.roles.claim(role)
		await this.world.advance(50)
		const result = await pending
		if (result.status === 'claimed')
			return { status: 'claimed', release: () => void result.handle.release() }
		if (result.status === 'held')
			return {
				status: 'held',
				ownerId: result.owner.kind === 'owned' ? result.owner.epochId : null,
			}
		return { status: 'other', raw: result.status }
	}
	claimNoWait(role: string) {
		return this.t.roles.claim(role)
	}
	ownerOf(role: string) {
		const owner = this.t.roles.owner(role)
		return owner.kind === 'owned' ? owner.epochId : null
	}
	async destroy() {
		const done = this.t.destroy()
		await this.world.advance(50)
		await done
	}
	crash() {
		this.doc.crash()
	}
	freeze() {
		this.doc.freeze()
	}
	isFrozen() {
		return this.doc.state === 'frozen'
	}
	healthy() {
		return this.t.status() === 'active'
	}
	sendApp(key: string, value: number) {
		this.t.channel.send(key, value)
	}
	recordApp(keys: string[]) {
		const seen: string[] = []
		for (const key of keys) this.t.channel.on(key, () => seen.push(key))
		return seen
	}
	whenFlushing(_key: string, fn: () => void) {
		// 0.7 queues nothing: a send goes out at once. The listener runs when the instance becomes
		// active, which is the point where 0.5 flushes its queue.
		this.t.on('status', (status) => {
			if (status === 'active') fn()
		})
	}
	sendInvalid() {
		try {
			this.t.channel.send('', 1)
		} catch {
			// the call is refused at once and nothing is queued
		}
	}
	async reload(): Promise<Peer> {
		await this.doc.close()
		await this.world.advance(500)
		return this.adapter.tab({ namespace: this.namespace })
	}
}

class V1Adapter implements Adapter {
	readonly version = '0.7' as const
	readonly world = new World({ seed: 7 })
	private children: V1Peer[] = []

	async tab(options: TabOptions = {}): Promise<Peer> {
		const doc = this.world.document({ hidden: options.hidden ?? false })
		const peer = new V1Peer(this, doc, options.namespace ?? NS, options)
		if (options.awaitReady !== false) await this.world.advance(2000)
		return peer
	}
	advance(ms: number) {
		return this.world.advance(ms)
	}
	now() {
		return this.world.now
	}
	jumpClock(ms: number) {
		this.world.now += ms
	}
	storageKeyCount() {
		// The memory runtime has no storage and the core never names one.
		return 0
	}
	clearStorage() {}
	heldLocks() {
		return this.world
			.lockTable()
			.filter((l) => l.name.startsWith('tabula-js:') && l.held && l.mode === 'exclusive')
			.map((l) => l.name)
	}
	popupsClaim(role: string) {
		this.world.onOpen = (url) => {
			const doc = this.world.document({ url })
			const child = new V1Peer(this, doc, NS, {})
			this.children.push(child)
			void child.t.ready.then(() => child.t.roles.claim(role))
			return doc
		}
	}
	open(peer: Peer, role: string): OpenTracker {
		const p = peer as V1Peer
		let outcome: OpenOutcome = { kind: 'pending', raw: 'pending' }
		p.doc
			.gesture(() => p.t.roles.open(role, 'https://app.test/popup'))
			.then(
				(r) => {
					outcome = {
						kind:
							r.status === 'opened' || r.status === 'focused'
								? 'opened'
								: r.status === 'timeout'
									? 'timeout'
									: 'other',
						raw: r.status,
					}
				},
				(e) => {
					outcome = { kind: 'other', raw: code(e) }
				},
			)
		return { outcome: () => outcome }
	}
	async openCallTiming(peer: Peer, role: string) {
		const p = peer as V1Peer
		const before = p.hooks.opened.length
		let syncCall = false
		let result: Promise<unknown> = Promise.resolve()
		p.doc.gesture(() => {
			result = p.t.roles.open(role, 'https://app.test/popup')
			syncCall = p.hooks.opened.length > before
		})
		void result.catch(() => {})
		await this.world.advance(50)
		return { syncCall, afterMicrotasks: syncCall ? 0 : null }
	}
	internalNameDeliveries(peer: Peer) {
		const p = peer as V1Peer
		const names = [
			'n',
			'p',
			'a',
			'o',
			'f',
			'open',
			'focus',
			'nudge',
			'presence',
			'view:intent-claim',
		]
		const got: string[] = []
		for (const name of names) {
			try {
				p.t.on(name as any, () => got.push(`event:${name}`))
			} catch {
				// not a subscribable event: nothing can be delivered under it
			}
			p.t.channel.on(name, () => got.push(`message:${name}`))
		}
		return () => got
	}
	async mutateReads(peer: Peer, what: 'values' | 'members') {
		const p = peer as V1Peer
		const other = (await this.tab()) as V1Peer
		other.t.members.announce({ nested: { n: 1 } })
		await p.claim('r')
		await this.world.advance(1000)
		// 'values' reads the meta another tab announced; 'members' reads this tab's own record.
		const self = () =>
			p.t.members.list()?.find((m) => (what === 'values' ? m.epochId === other.id() : m.self))
		const snapshot = () =>
			JSON.stringify(
				what === 'values'
					? { meta: self()?.meta }
					: {
							visible: self()?.visible,
							id: self()?.epochId,
							roles: self()?.roles,
							leader: p.t.leader.owner(),
							role: p.t.roles.owner('r'),
						},
			)
		const before = snapshot()
		const attempt = (fn: () => void) => {
			try {
				fn()
			} catch {
				// a frozen value refuses the write
			}
		}
		const member = self() as any
		if (what === 'values') {
			attempt(() => {
				member.meta.nested.n = 99
			})
		} else {
			attempt(() => {
				member.visible = false
			})
			attempt(() => {
				member.epochId = 'forged'
			})
			attempt(() => member.roles.push('forged'))
			attempt(() => {
				;(p.t.leader.owner() as any).kind = 'vacant'
			})
			attempt(() => {
				;(p.t.roles.owner('r') as any).self = false
			})
		}
		return { before, after: snapshot() }
	}
	async duplicateInstance(peer: Peer) {
		const p = peer as V1Peer
		try {
			createTabula({ namespace: p.namespace }, p.doc)
			return { threw: null, sameId: null, detail: 'second instance created' }
		} catch (error) {
			// Only the contract's code counts as a refusal.
			return {
				threw: code(error) === 'duplicate' ? 'duplicate' : null,
				sameId: null,
				detail: `second instance threw ${code(error)}`,
			}
		}
	}
	async idsAcrossNamespaces(): Promise<[string, string]> {
		const doc = this.world.document()
		const one = createTabula({ namespace: 'one' }, doc)
		const two = createTabula({ namespace: 'two' }, doc)
		await this.world.advance(2000)
		return [one.epochId() ?? '', two.epochId() ?? '']
	}
	async sendAfterDestroy() {
		const peer = (await this.tab()) as V1Peer
		await peer.destroy()
		try {
			const sent = peer.t.channel.send('m', 1)
			return { threw: null, detail: `send returned ${sent}` }
		} catch (error) {
			return {
				threw: code(error) === 'destroyed' ? 'destroyed' : null,
				detail: `send threw ${code(error)}`,
			}
		}
	}
	async destroyUnderFault(role: string) {
		const peer = (await this.tab()) as V1Peer
		await peer.claim(role)
		peer.hooks.faulty = true
		await peer.destroy().catch(() => {})
		await this.world.advance(1000)
		return { faultsInjected: peer.hooks.faults }
	}
	async claimWhileVacancyChecked(role: string) {
		const owner = (await this.tab()) as V1Peer
		const observer = (await this.tab()) as V1Peer
		const claimant = (await this.tab()) as V1Peer
		await owner.claim(role)
		owner.crash()
		// The browser releases a crashed document's locks after its crash delay; peers check then.
		await this.world.advance(300)
		void observer
		const result = await claimant.claim(role)
		return { result, probeObserved: null }
	}
	async keyAdmission() {
		const peer = await this.tab()
		const surface = Object.keys((peer as V1Peer).t)
		return {
			stateSurface: surface.includes('state'),
			setsAgree: null,
			detail: `public surface ${surface.join(',')}`,
		}
	}
	async dispose() {
		for (const doc of this.world.documents) await doc.close().catch(() => {})
	}
}

export const v1 = () => new V1Adapter()
