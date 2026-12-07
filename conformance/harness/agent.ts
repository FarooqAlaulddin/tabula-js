// The per-tab control surface shared by both drivers. Every method takes and returns
// JSON-serializable values, so the Playwright driver can call it through page.evaluate
// and the memory driver can call it directly. It runs inside the tab, against that
// tab's own Tabula instances (one per namespace).
import type { Tabula, TabulaOptions } from '../../packages/tabula/src/index'

export type Plain = null | boolean | number | string | Plain[] | { [key: string]: Plain }

export interface CreateResult {
	ok: boolean
	code?: string
	name?: string
	/** Reads taken synchronously right after construction, before the first snapshot. */
	initial?: { status: string; leader: Plain; members: Plain; capabilities: Plain }
}

export interface AgentApi {
	create(namespace: string, options?: { freeze?: 'keep' | 'release-leader' }): CreateResult
	/** Creates the instance and sends one message in the same call stack. */
	createAndSend(namespace: string, type: string, data: Plain): Plain
	ready(namespace: string): Promise<Plain>
	capabilities(namespace: string): Plain
	status(namespace: string): string
	epochId(namespace: string): string | null
	destroy(namespace: string): Promise<CreateResult>
	/** Registers a leader task that records start and abort reasons in leaderLog. */
	leaderRun(namespace: string): void
	leaderStop(namespace: string): Promise<void>
	leaderLog(namespace: string): string[]
	leaderEnd(namespace: string): Plain
	leaderOwner(namespace: string): Plain
	/** Resolves to the claim status, or to { ok: false, code } when claim throws. */
	claim(namespace: string, role: string): Promise<Plain>
	release(namespace: string, role: string): Promise<void>
	handleEnd(namespace: string, role: string): string | null
	roleOwner(namespace: string, role: string): Plain
	members(namespace: string): Plain
	announce(namespace: string, meta: Plain): void
	listen(namespace: string, type: string): void
	received(namespace: string, type: string): Plain[]
	send(namespace: string, type: string, data: Plain): Plain
}

interface Slot {
	tabula: Tabula<any, any>
	leaderLog: string[]
	leaderEnd: Plain
	registration: { stop(): Promise<void> } | null
	handles: Map<string, { reason: string | null; release(): Promise<void> }>
	received: Map<string, Plain[]>
}

export function createAgent(make: (options: TabulaOptions) => Tabula<any, any>): AgentApi {
	const slots = new Map<string, Slot>()
	const slot = (namespace: string): Slot => {
		const found = slots.get(namespace)
		if (!found) throw new Error(`no instance for ${namespace}`)
		return found
	}
	const errorOf = (error: unknown): CreateResult => ({
		ok: false,
		code: (error as { code?: string })?.code,
		name: (error as { name?: string })?.name,
	})
	const plain = (value: unknown): Plain => JSON.parse(JSON.stringify(value ?? null))

	return {
		create(namespace, options = {}) {
			try {
				const tabula = make({ namespace, ...options })
				slots.set(namespace, {
					tabula,
					leaderLog: [],
					leaderEnd: null,
					registration: null,
					handles: new Map(),
					received: new Map(),
				})
				return {
					ok: true,
					initial: {
						status: tabula.status(),
						leader: plain(tabula.leader.owner()),
						members: plain(tabula.members.list()),
						capabilities: plain(tabula.capabilities()),
					},
				}
			} catch (error) {
				return errorOf(error)
			}
		},
		createAndSend(namespace, type, data) {
			const created = this.create(namespace)
			if (!created.ok) return plain(created)
			return this.send(namespace, type, data)
		},
		async ready(namespace) {
			return plain(await slot(namespace).tabula.ready)
		},
		capabilities: (namespace) => plain(slot(namespace).tabula.capabilities()),
		status: (namespace) => slot(namespace).tabula.status(),
		epochId: (namespace) => slot(namespace).tabula.epochId(),
		async destroy(namespace) {
			try {
				await slot(namespace).tabula.destroy()
				return { ok: true }
			} catch (error) {
				return errorOf(error)
			}
		},
		leaderRun(namespace) {
			const s = slot(namespace)
			const registration = s.tabula.leader.run((signal) => {
				s.leaderLog.push('start')
				return new Promise<void>((resolve) => {
					const end = () => {
						s.leaderLog.push(`abort:${String(signal.reason)}`)
						resolve()
					}
					if (signal.aborted) end()
					else signal.addEventListener('abort', end, { once: true })
				})
			})
			s.registration = registration
			registration.done.then((end) => {
				s.leaderEnd = plain({ reason: end.reason })
			})
		},
		async leaderStop(namespace) {
			await slot(namespace).registration?.stop()
		},
		leaderLog: (namespace) => [...slot(namespace).leaderLog],
		leaderEnd: (namespace) => slot(namespace).leaderEnd,
		leaderOwner: (namespace) => plain(slot(namespace).tabula.leader.owner()),
		async claim(namespace, role) {
			const s = slot(namespace)
			let result: Awaited<ReturnType<typeof s.tabula.roles.claim>>
			try {
				result = await s.tabula.roles.claim(role)
			} catch (error) {
				return plain(errorOf(error))
			}
			if (result.status === 'claimed') {
				const handle = result.handle
				s.handles.set(role, {
					get reason() {
						return handle.reason
					},
					release: () => handle.release(),
				})
				return { status: 'claimed' }
			}
			return plain(result)
		},
		async release(namespace, role) {
			await slot(namespace).handles.get(role)?.release()
		},
		handleEnd: (namespace, role) => slot(namespace).handles.get(role)?.reason ?? null,
		roleOwner: (namespace, role) => plain(slot(namespace).tabula.roles.owner(role)),
		members: (namespace) => plain(slot(namespace).tabula.members.list()),
		announce(namespace, meta) {
			slot(namespace).tabula.members.announce(meta)
		},
		listen(namespace, type) {
			const s = slot(namespace)
			const list: Plain[] = []
			s.received.set(type, list)
			s.tabula.channel.on(type, (data, meta) => {
				list.push(plain({ data, from: meta.from }))
			})
		},
		received: (namespace, type) => [...(slot(namespace).received.get(type) ?? [])],
		send(namespace, type, data) {
			try {
				return slot(namespace).tabula.channel.send(type, data as never)
			} catch (error) {
				return plain(errorOf(error))
			}
		},
	}
}
