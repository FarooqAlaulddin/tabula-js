// Lane 3 page entry: the real core on the real browser runtime, behind a gating proxy.
// The test drives it from CDP through window.l3 (Runtime.evaluate). Every value that
// crosses the boundary is JSON.
import { type Tabula, createTabulaOn } from '../../packages/tabula/src/core'
import { type Port, type Runtime, browserRuntime } from '../../packages/tabula/src/runtime'

type Barrier = 'grant' | 'nudge' | 'release'
interface Entry {
	t: number
	k: string
	ep: string | null
	[key: string]: unknown
}

const params = new URLSearchParams(location.search)
const noChannel = params.get('nochan') === '1'
const log: Entry[] = []
const incoming: Entry[] = []
const ticks: number[] = []
setInterval(() => ticks.push(Date.now()), 50)

let tabula: Tabula<any, any> | null = null
const epochNow = (): string | null => {
	try {
		return tabula?.epochId() ?? null
	} catch {
		return null
	}
}
const note = (k: string, extra: Record<string, unknown> = {}) =>
	log.push({ t: Date.now(), k, ep: epochNow(), ...extra })

// --- gate ------------------------------------------------------------------------
// A one-shot barrier on the role (view) lock. 'grant': the lock callback is entered but
// the core is not told until the gate opens. 'nudge': the core processes the grant and
// posts its nudge, then the callback is held. 'release': the core releases the hold, but
// the lock callback stays pending until the gate opens. The gate opens on command, and on
// pagehide (after the core's own listener), as a real pending callback would run before
// the page left.
const gate = {
	armed: null as Barrier | null,
	reached: null as Barrier | null,
	opened: false,
	wait: null as Promise<void> | null,
	open: () => {},
	arm(barrier: Barrier) {
		this.armed = barrier
		this.reached = null
		this.opened = false
		this.wait = new Promise<void>((resolve) => {
			this.open = () => {
				this.opened = true
				resolve()
			}
		})
	},
	reach(barrier: Barrier): boolean {
		if (this.armed !== barrier || this.reached) return false
		this.reached = barrier
		note('gate-reached', { barrier })
		return true
	},
}
addEventListener('pagehide', () => queueMicrotask(() => gate.open()))

let inRoleGrant = false

function gatedRuntime(): Runtime {
	const base = browserRuntime()
	const locks = base.locks
	return {
		...base,
		locks: locks && {
			query: () => locks.query(),
			request(name, options, callback) {
				const isRole = name.includes(':view:')
				note('lock-request', { name })
				if (!isRole) return locks.request(name, options, callback)
				return locks.request(name, options, (lock) => {
					if (!lock) return callback(lock)
					note('lock-grant', { name })
					if (gate.reach('grant')) {
						return (gate.wait as Promise<void>).then(() => callback(lock))
					}
					if (gate.reached === 'grant') return callback(lock)
					inRoleGrant = true
					let result: unknown
					try {
						result = callback(lock)
					} finally {
						inRoleGrant = false
					}
					// Without a channel there is no nudge to wait after: the grant itself is the step.
					if (noChannel) gate.reach('nudge')
					const afterNudge = gate.reached === 'nudge' && !gate.opened
					return Promise.resolve(result).then(async (value) => {
						// 'nudge' holds the lock until the gate opens; 'release' reaches here only
						// once the core has released the hold, and holds the browser lock past it.
						if (afterNudge) await gate.wait
						else if (gate.reach('release')) await gate.wait
						return value
					})
				})
			},
		},
		channel(name): Port | null {
			if (noChannel) return null
			const port = base.channel(name)
			if (!port) return null
			const wrapped: Port = {
				onmessage: null,
				post(message) {
					note('post', { name, message: message as never })
					port.post(message)
					const m = message as { k?: string }
					if (inRoleGrant && m?.k === 'n') gate.reach('nudge')
				},
				close: () => port.close(),
			}
			port.onmessage = (data) => {
				incoming.push({ t: Date.now(), k: 'in', ep: epochNow(), message: data as never })
				wrapped.onmessage?.(data)
			}
			return wrapped
		},
	}
}

// --- instance wiring --------------------------------------------------------------

interface Wiring {
	ns: string
	options: Record<string, unknown>
}
let wiring: Wiring | null = null
const handles = new Map<string, { reason: string | null; release(): Promise<void> }>()
let registration: { stop(): Promise<void> } | null = null
let leaderRunning = false
let openPromise: Promise<unknown> | null = null
let openResult: unknown = null
let openConfig: { role: string; url: string; timeoutMs: number } | null = null
let claimResult: unknown = null

const plain = (value: unknown) => JSON.parse(JSON.stringify(value ?? null))

function create(options: { namespace: string; freeze?: 'keep' | 'release-leader' }) {
	wiring = { ns: options.namespace, options }
	const t = createTabulaOn<any, any>(gatedRuntime(), options)
	tabula = t
	note('create', { status: t.status() })
	t.on('status', (status) => {
		note('status', { status })
		if (status === 'suspended' || status === 'destroyed') leaderRunning = false
	})
	t.on('restored', () => note('restored'))
	t.leader.on('change', (owner) => note('leader-change', { owner }))
	t.roles.on('change', (change) => note('role-change', { change }))
	t.members.on('change', (members) =>
		note('members', { ids: (members ?? []).map((m) => m.epochId) }),
	)
	return { ok: true, epochId: t.epochId() }
}

const need = (): Tabula<any, any> => {
	if (!tabula) throw new Error('no instance')
	return tabula
}

const api = {
	create,
	async ready() {
		return plain(await need().ready)
	},
	runLeader() {
		const t = need()
		const reg = t.leader.run((signal) => {
			leaderRunning = true
			note('leader-start')
			return new Promise<void>((resolve) => {
				signal.addEventListener(
					'abort',
					() => {
						leaderRunning = false
						note('leader-abort', { reason: String(signal.reason) })
						resolve()
					},
					{ once: true },
				)
			})
		})
		registration = reg
		void reg.done.then((end) => note('leader-done', { reason: end.reason }))
	},
	/** Starts a claim and returns at once; the result lands in state().claim. */
	claim(role: string) {
		const t = need()
		claimResult = 'pending'
		void t.roles.claim(role).then(
			(result) => {
				if (result.status === 'claimed') {
					const handle = result.handle
					handles.set(role, {
						get reason() {
							return handle.reason
						},
						release: () => handle.release(),
					})
					claimResult = { status: 'claimed' }
				} else claimResult = plain(result)
				note('claim-result', { result: claimResult as never })
			},
			(error) => {
				claimResult = { error: String(error) }
			},
		)
	},
	/** Starts a release and returns at once; hold.done may wait on the gate. */
	release(role: string) {
		note('release-call', { role })
		void handles.get(role)?.release()
	},
	configureOpen(role: string, url: string, timeoutMs: number) {
		openConfig = { role, url, timeoutMs }
		openResult = 'idle'
	},
	/** The same call the button runs. Also usable with Runtime.evaluate userGesture. */
	open() {
		if (!openConfig) throw new Error('configureOpen first')
		const t = need()
		openResult = 'pending'
		note('open-call', { role: openConfig.role })
		const target = new URL(openConfig.url, location.href)
		if (noChannel) target.searchParams.set('nochan', '1')
		openPromise = t.roles
			.open(openConfig.role, target.href, { timeoutMs: openConfig.timeoutMs })
			.then(
				(result) => {
					openResult = { status: result.status, owner: plain((result as any).owner) }
					note('open-result', { status: result.status })
				},
				(error) => {
					openResult = { error: String(error) }
				},
			)
	},
	async destroy() {
		note('destroy-call')
		const done = need().destroy()
		return done.then(() => note('destroy-settled'))
	},
	/** destroy() without waiting: the caller opens the gate, then awaits destroyDone(). */
	destroyStart() {
		note('destroy-call')
		const t = need()
		;(window as any).__destroy = t.destroy().then(() => note('destroy-settled'))
	},
	async destroyDone() {
		await (window as any).__destroy
	},
	remount() {
		if (!wiring) throw new Error('nothing to remount')
		handles.clear()
		registration = null
		leaderRunning = false
		return create(wiring.options as { namespace: string })
	},
	gate: {
		arm: (barrier: Barrier) => gate.arm(barrier),
		open: () => gate.open(),
		state: () => ({ armed: gate.armed, reached: gate.reached, opened: gate.opened }),
	},
	state(role?: string) {
		const t = tabula
		const rolesOf = role ? [role] : []
		return plain({
			now: Date.now(),
			status: t?.status() ?? null,
			epochId: t?.epochId() ?? null,
			caps: t?.capabilities() ?? null,
			leaderOwner: t?.leader.owner() ?? null,
			roleOwners: Object.fromEntries(rolesOf.map((r) => [r, t?.roles.owner(r) ?? null])),
			members: t?.members.list() ?? null,
			handles: Object.fromEntries([...handles].map(([r, h]) => [r, h.reason])),
			leaderRunning,
			claim: claimResult,
			open: openResult,
			log,
			incoming,
			ticks: ticks.length,
			hidden: document.visibilityState,
			href: location.href,
		})
	},
}
;(window as any).l3 = api

// The button the popup-gesture test clicks with a real mouse event.
const button = document.createElement('button')
button.id = 'open'
button.textContent = 'open'
button.style.cssText = 'position:fixed;left:20px;top:20px;width:160px;height:60px'
button.addEventListener('click', () => api.open())
document.body.append(button)

for (const type of ['freeze', 'resume'] as const)
	document.addEventListener(type, () => note(type, { ticks: ticks.length }))
addEventListener('pagehide', (e) => note('pagehide', { persisted: e.persisted }))
addEventListener('pageshow', (e) => note('pageshow', { persisted: e.persisted }))

// A popup opened by roles.open() claims the role it was opened for.
const auto = params.get('auto')
const ns = params.get('ns')
if (auto && ns) {
	api.create({ namespace: ns })
	void api.ready().then(() => api.claim(auto))
}
