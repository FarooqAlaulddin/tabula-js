// The composed barrier matrix (MASTERPLAN section 8, lane 3): A owns membership, leadership
// and a role; B observes and waits; C opens the role. A is paused at one of three barriers
// and then suffers one of four events. Run with the channel on, then with it disabled, and
// under both freeze policies ('keep' and 'release-leader', CONTRACT-v2 G11).
import { sleep } from './lib.mjs'

const ROLE = 'editor'
const BARRIERS = ['grant', 'nudge', 'release']
const EVENTS = ['freeze', 'bfcache', 'destroy', 'crash']
const POLICIES = ['keep', 'release-leader']
const OPEN_TIMEOUT = 4000
// Without a channel, owner changes are seen at the backstop (15 s, CONTRACT-v2 section on limits).
const SETTLE_ON = 10000
const SETTLE_OFF = 25000

const l3 = (chrome, page, expr) => chrome.ev(page, `l3.${expr}`)

async function until(fn, ms, what) {
	const t0 = Date.now()
	let last
	while (Date.now() - t0 < ms) {
		try {
			last = await fn()
			if (last) return last
		} catch (error) {
			last = error
		}
		await sleep(50)
	}
	throw new Error(`timeout waiting for ${what}${last instanceof Error ? `: ${last.message}` : ''}`)
}

/** The lock table as B sees it, reduced to this namespace. */
async function lockTable(chrome, B, ns) {
	return chrome.ev(
		B,
		`navigator.locks.query().then(q => {
			const keep = (l) => l.name.startsWith('tabula-js:') && l.name.includes(${JSON.stringify(ns)})
			const pick = (l) => ({ name: l.name, mode: l.mode, clientId: l.clientId })
			return { held: q.held.filter(keep).map(pick), pending: q.pending.filter(keep).map(pick) }
		})`,
	)
}

function names(ns) {
	return {
		member: `tabula-js:v2:${ns}:t:`,
		leader: `tabula-js:v1:${ns}:leader`,
		role: `tabula-js:v1:${ns}:view:${ROLE}`,
	}
}

/** Who holds what, from the browser's own table. */
function truthOf(table, ns) {
	const n = names(ns)
	const epochOfClient = new Map()
	for (const lock of table.held)
		if (lock.name.startsWith(n.member))
			epochOfClient.set(lock.clientId, lock.name.slice(n.member.length))
	const holder = (name) => {
		const lock = table.held.find((l) => l.name === name)
		return lock
			? { clientId: lock.clientId, epoch: epochOfClient.get(lock.clientId) ?? null }
			: null
	}
	return { epochOfClient, leader: holder(n.leader), role: holder(n.role) }
}

/** One reader's owner reads against the truth. Returns problems tagged by assertion. */
function checkReader(who, state, truth, dead) {
	const problems = []
	const reads = [
		['leader', state.leaderOwner, truth.leader],
		[`role:${ROLE}`, state.roleOwners?.[ROLE], truth.role],
	]
	for (const [what, read, held] of reads) {
		if (!read) {
			problems.push({ a: 'converged', msg: `${who} ${what} read is null` })
			continue
		}
		if (read.kind === 'owned') {
			if (read.epochId && dead.has(read.epochId))
				problems.push({
					a: 'false-owned',
					msg: `${who} ${what} owned by dead epoch ${read.epochId}`,
				})
			else if (!held)
				problems.push({ a: 'false-owned', msg: `${who} ${what} owned but nothing holds the lock` })
			else if ((read.epochId ?? null) !== held.epoch)
				problems.push({
					a: 'false-owned',
					msg: `${who} ${what} owned by ${read.epochId} but holder is ${held.epoch}`,
				})
			else if (read.self !== (read.epochId === state.epochId))
				problems.push({ a: 'false-owned', msg: `${who} ${what} self=${read.self} wrong` })
		} else if (held) {
			const own = held.epoch !== null && held.epoch === state.epochId
			problems.push({
				a: 'converged',
				msg: `${who} ${what} reads ${read.kind}, holder is ${held.epoch ?? 'orphan'}${own ? ' (itself)' : ''}`,
			})
		}
	}
	return problems
}

async function runCell(chrome, base, cell, n) {
	const { barrier, event, chan, policy } = cell
	const ns = `l3-${n}`
	const res = { assertions: [], notes: [] }
	const check = (name, ok, detail = '') => res.assertions.push({ name, ok: !!ok, detail })
	const known = new Set((await chrome.targets()).map((t) => t.targetId))
	// The leader lock is exclusive: no sample of the lock table may show two holders.
	let maxLeaderHolders = 0
	let tableSamples = 0
	const sampled = async (page) => {
		const table = await lockTable(chrome, page, ns)
		tableSamples += 1
		const holders = table.held.filter((l) => l.name === names(ns).leader).length
		maxLeaderHolders = Math.max(maxLeaderHolders, holders)
		return table
	}
	const pages = []
	const url = (q = '') => `${base}/harness.html?${chan === 'off' ? 'nochan=1&' : ''}${q}`
	let A = null
	let B = null
	let C = null
	try {
		// --- setup: A owns membership and leadership; B waits for leadership; C can open.
		A = await chrome.newPage(url())
		pages.push(A)
		B = await chrome.newPage(url())
		pages.push(B)
		C = await chrome.newPage(url())
		pages.push(C)
		const opts = `{ namespace: ${JSON.stringify(ns)}, freeze: ${JSON.stringify(policy)} }`
		await l3(chrome, A, `create(${opts})`)
		await l3(chrome, A, 'ready()')
		l3(chrome, A, 'runLeader()')
		await until(() => l3(chrome, A, 'state()').then((s) => s.leaderRunning), 5000, 'A leader start')
		await l3(chrome, B, `create(${opts})`)
		await l3(chrome, B, 'ready()')
		await l3(chrome, B, 'runLeader()')
		await l3(chrome, C, `create(${opts})`)
		await l3(chrome, C, 'ready()')
		const target = `${base}/harness.html?auto=${ROLE}&ns=${ns}&freeze=${policy}`
		await l3(
			chrome,
			C,
			`configureOpen(${JSON.stringify(ROLE)}, ${JSON.stringify(target)}, ${OPEN_TIMEOUT})`,
		)
		await chrome.activate(C)

		const stateA0 = await l3(chrome, A, `state(${JSON.stringify(ROLE)})`)
		const epochA = stateA0.epochId
		const dead = new Set()

		// --- barrier: pause A.
		if (barrier === 'release') {
			await l3(chrome, A, `claim(${JSON.stringify(ROLE)})`)
			await until(
				() => l3(chrome, A, 'state()').then((s) => s.claim?.status === 'claimed'),
				5000,
				'A claim',
			)
			await l3(chrome, A, "gate.arm('release')")
			await l3(chrome, A, `release(${JSON.stringify(ROLE)})`)
		} else {
			await l3(chrome, A, `gate.arm(${JSON.stringify(barrier)})`)
			await l3(chrome, A, `claim(${JSON.stringify(ROLE)})`)
		}
		const reached = await until(
			() => l3(chrome, A, 'gate.state()').then((g) => g.reached === barrier && g),
			5000,
			`barrier ${barrier}`,
		).catch(() => null)
		check('barrier-reached', reached, reached ? '' : `gate never reached ${barrier}`)
		if (!reached) return res
		const table0 = await sampled(B)
		const truth0 = truthOf(table0, ns)
		const clientA = [...truth0.epochOfClient].find(([, e]) => e === epochA)?.[0] ?? null
		check(
			'setup-ownership',
			truth0.leader?.epoch === epochA && clientA,
			`leader holder ${truth0.leader?.epoch} A ${epochA}`,
		)
		check(
			'role-lock-held-at-barrier',
			truth0.role?.clientId === clientA,
			`role holder ${JSON.stringify(truth0.role)}`,
		)
		const bState0 = await l3(chrome, B, 'state()')
		const epochB = bState0.epochId

		// --- event.
		let tDead = null
		let openedGesture = false
		const clickOpen = async () => {
			await chrome.activate(C)
			await sleep(200)
			await chrome.click(C, 100, 50)
			openedGesture = true
		}
		let aAlive = true
		if (event === 'freeze') {
			await chrome.activate(C)
			await sleep(200)
			await chrome.freeze(A)
			await sleep(1500)
			// While A is frozen: the policy decides who holds the leader lock (G11).
			const frozenTable = await sampled(B)
			const holder = truthOf(frozenTable, ns).leader
			const bLeadsFrozen = (await l3(chrome, B, 'state()')).leaderRunning === true
			if (policy === 'keep')
				check(
					'frozen-keeps-leader-lock',
					holder?.epoch === epochA && !bLeadsFrozen,
					`holder ${holder?.epoch ?? 'none'} (A ${epochA}) B leads ${bLeadsFrozen}`,
				)
			else
				check(
					'frozen-released-leader-lock',
					holder?.epoch !== epochA && holder?.epoch === epochB && bLeadsFrozen,
					`holder ${holder?.epoch ?? 'none'} (A ${epochA} B ${epochB}) B leads ${bLeadsFrozen}`,
				)
			await clickOpen()
		} else if (event === 'bfcache') {
			await chrome.bfcacheAway(A, `${base}/away.html`)
			await sleep(1000)
			tDead = Date.now()
			dead.add(epochA)
			await clickOpen()
		} else if (event === 'destroy') {
			await l3(chrome, A, 'destroyStart()')
			tDead = Date.now()
			dead.add(epochA)
			await sleep(300)
			await clickOpen()
		} else {
			const crashed = await chrome.crash(A)
			tDead = Date.now()
			dead.add(epochA)
			await chrome.closePage(A)
			aAlive = false
			const gone = await until(
				async () => !(await chrome.targetExists(A.targetId)),
				5000,
				'A gone',
			).catch(() => false)
			check('crash-precondition', crashed && gone, `targetCrashed=${crashed} gone=${gone}`)
			await sleep(300)
			await clickOpen()
		}
		// open() always settles.
		const opened = await until(
			async () => {
				const s = await l3(chrome, C, 'state()')
				return s.open && s.open !== 'pending' && s.open !== 'idle' ? s.open : null
			},
			OPEN_TIMEOUT + 3000,
			'C open to settle',
		).catch(() => null)
		check('open-settles', openedGesture && opened, `open result ${JSON.stringify(opened)}`)
		res.notes.push(`open=${opened ? opened.status : 'NONE'}`)

		// --- finish the event.
		if (event === 'freeze') {
			await chrome.resume(A)
			await until(
				async () => (await l3(chrome, A, 'state()')).log.some((e) => e.k === 'resume'),
				5000,
				'A resume',
			)
			await l3(chrome, A, 'gate.open()')
			const log = (await l3(chrome, A, 'state()')).log
			const fz = log.find((e) => e.k === 'freeze')
			const rs = log.find((e) => e.k === 'resume')
			check(
				'freeze-precondition',
				fz && rs && fz.ticks === rs.ticks && rs.t - fz.t >= 1000,
				`freeze event ${!!fz} resume event ${!!rs} ticks ${fz?.ticks}->${rs?.ticks} dur ${rs && fz ? rs.t - fz.t : '?'}ms`,
			)
			const aborts = log.filter((e) => e.k === 'leader-abort' && e.t >= fz.t && e.t <= rs.t)
			if (policy === 'keep')
				check(
					'keep-no-abort-at-freeze',
					aborts.length === 0,
					`aborts in freeze window ${JSON.stringify(aborts.map((e) => e.reason))}`,
				)
			else
				check(
					'release-aborts-frozen',
					aborts.length === 1 && aborts[0].reason === 'frozen',
					`aborts in freeze window ${JSON.stringify(aborts.map((e) => e.reason))}`,
				)
		} else if (event === 'bfcache') {
			await chrome.bfcacheBack(A)
			const back = await until(
				async () => {
					const s = await l3(chrome, A, 'state()')
					const shows = s.log.filter((e) => e.k === 'pageshow')
					return shows.length >= 2 && s
				},
				8000,
				'A pageshow after back',
			).catch(() => null)
			const nrr = await chrome
				.ev(
					A,
					"JSON.stringify(performance.getEntriesByType('navigation')[0]?.notRestoredReasons ?? null)",
				)
				.catch((e) => `ev failed ${e.message}`)
			res.notes.push(`notRestoredReasons=${nrr}`)
			const shows = back?.log.filter((e) => e.k === 'pageshow') ?? []
			const hides = back?.log.filter((e) => e.k === 'pagehide') ?? []
			check(
				'bfcache-precondition',
				shows.at(-1)?.persisted === true && hides.at(-1)?.persisted === true,
				`pagehide persisted ${JSON.stringify(hides.map((e) => e.persisted))} pageshow persisted ${JSON.stringify(shows.map((e) => e.persisted))}`,
			)
			if (back) await l3(chrome, A, 'gate.open()')
			const suspended = back?.log.find((e) => e.k === 'status' && e.status === 'suspended')
			if (suspended) tDead = suspended.t
		} else if (event === 'destroy') {
			await l3(chrome, A, 'gate.open()')
			await l3(chrome, A, 'destroyDone()')
			const st = await l3(chrome, A, 'state()')
			const settled = st.log.find((e) => e.k === 'destroy-settled')
			if (settled) tDead = settled.t
			await l3(chrome, A, 'remount()')
			await l3(chrome, A, 'ready()')
		}

		// --- settle: poll until every reader agrees with the lock table, else take the last look.
		const readers = [...(aAlive ? [['A', A]] : []), ['B', B], ['C', C]]
		let problems = []
		let table = null
		let states = {}
		const t0 = Date.now()
		while (Date.now() - t0 < (chan === 'off' ? SETTLE_OFF : SETTLE_ON)) {
			table = await sampled(B)
			const truth = truthOf(table, ns)
			problems = []
			states = {}
			for (const [who, page] of readers) {
				states[who] = await l3(chrome, page, `state(${JSON.stringify(ROLE)})`)
				problems.push(...checkReader(who, states[who], truth, dead))
			}
			if (problems.length === 0) break
			await sleep(250)
		}
		res.notes.push(`settled=${problems.length === 0 ? `${Date.now() - t0}ms` : 'NO'}`)
		await sleep(400)
		table = await sampled(B)
		const truth = truthOf(table, ns)

		const falseOwned = problems.filter((p) => p.a === 'false-owned')
		check(
			'at-most-one-leader-holder',
			maxLeaderHolders <= 1,
			`max leader lock holders ${maxLeaderHolders} over ${tableSamples} samples`,
		)
		check('no-false-owned', falseOwned.length === 0, falseOwned.map((p) => p.msg).join('; '))
		const converged = problems.filter((p) => p.a === 'converged')
		res.converged = converged
		check('converged', converged.length === 0, converged.map((p) => p.msg).join('; '))

		// no old-epoch action: the dead epoch posts, requests or runs nothing after it died.
		const late = []
		if (tDead !== null) {
			for (const who of ['B', 'C']) {
				for (const e of states[who]?.incoming ?? []) {
					const m = e.message
					if (e.t > tDead && m && dead.has(m.e)) late.push(`${who} got ${m.k} from dead ${m.e}`)
				}
			}
			if (aAlive) {
				const sa = states.A
				for (const e of sa.log) {
					if (e.t <= tDead || !e.ep || !dead.has(e.ep)) continue
					if (e.k === 'post' && e.message?.k === 'n' && event === 'destroy') continue
					if (['post', 'lock-request', 'leader-start'].includes(e.k))
						late.push(
							`A ${e.k} ${e.name ?? ''} ${JSON.stringify(e.message ?? '')} at epoch ${e.ep}`,
						)
				}
			}
		}
		check('no-old-epoch-action', late.length === 0, late.join('; '))

		// no leaked lock.
		const leaks = []
		const everything = [
			...table.held.map((l) => ({ ...l, state: 'held' })),
			...table.pending.map((l) => ({ ...l, state: 'pending' })),
		]
		for (const lock of everything)
			for (const d of dead) if (lock.name.includes(d)) leaks.push(`${lock.state} ${lock.name}`)
		const aNow = states.A
		const clientsA = new Set([clientA])
		if (aNow?.epochId) {
			const c = [...truth.epochOfClient].find(([, e]) => e === aNow.epochId)?.[0]
			if (c) clientsA.add(c)
		}
		const live = new Set([...truth.epochOfClient.values()])
		for (const lock of table.held) {
			const isLeader = lock.name === names(ns).leader
			const isRole = lock.name === names(ns).role
			if (!isLeader && !isRole) continue
			const aOwns = clientsA.has(lock.clientId)
			if (!aOwns) {
				// Held by someone else: must be a live member (B, C or a popup), never an orphan.
				if (!truth.epochOfClient.has(lock.clientId))
					leaks.push(`held ${lock.name} by client with no member lock (orphan)`)
				continue
			}
			if (!aAlive) leaks.push(`held ${lock.name} by crashed client`)
			else if (isRole && aNow.handles?.[ROLE] !== null) {
				leaks.push(`held ${lock.name} by A though its handle is ${aNow.handles?.[ROLE] ?? 'gone'}`)
			} else if (isLeader && !aNow.leaderRunning)
				leaks.push(`held ${lock.name} by A though its leader task is not running`)
		}
		if (!aAlive)
			for (const lock of everything)
				if (lock.clientId === clientA) leaks.push(`${lock.state} ${lock.name} of crashed client`)
		check('no-leaked-lock', leaks.length === 0, leaks.join('; '))
		void live

		// Leadership does not vanish: after A died or suspended, B (waiting) runs the leader task.
		if (event !== 'freeze') {
			const leaderEpoch = truth.leader?.epoch
			const bLeads = states.B?.leaderRunning === true
			check(
				'successor-leader',
				bLeads && leaderEpoch === epochB,
				`B running=${bLeads} leader lock holder ${leaderEpoch ?? 'none'} (B ${epochB})`,
			)
		}
		res.notes.push(
			`leader=${truth.leader?.epoch === epochB ? 'B' : truth.leader?.epoch === epochA ? 'A' : (truth.leader?.epoch ?? 'none')}`,
		)
		return res
	} catch (error) {
		check(
			'cell-error',
			false,
			`${error.message ?? error} @ ${String(error.stack).split('\n')[1]?.trim()}`,
		)
		return res
	} finally {
		for (const page of pages) await chrome.closePage(page)
		for (const t of await chrome.targets()) {
			if (!known.has(t.targetId) && t.type === 'page')
				await chrome.closePage({ targetId: t.targetId })
		}
		await sleep(300)
	}
}

export async function runBarrier({ chrome, base }) {
	const cells = []
	const only = process.argv.slice(3)
	for (const policy of POLICIES)
		for (const chan of ['on', 'off'])
			for (const barrier of BARRIERS)
				for (const event of EVENTS) {
					const label = `barrier=${barrier} event=${event} channel=${chan} freeze=${policy}`
					if (only.every((f) => label.includes(f))) cells.push({ chan, barrier, event, policy })
				}
	let passed = 0
	let failed = 0
	const failures = []
	let n = 0
	for (const cell of cells) {
		n += 1
		const t0 = Date.now()
		const res = await runCell(chrome, base, cell, n)
		const bad = res.assertions.filter((a) => !a.ok)
		const label = `barrier=${cell.barrier} event=${cell.event} channel=${cell.chan} freeze=${cell.policy}`
		if (bad.length === 0) {
			passed += 1
			console.log(`PASS ${label} [${res.notes.join(' ')}] (${Date.now() - t0}ms)`)
		} else {
			failed += 1
			failures.push({ label, bad })
			console.log(`FAIL ${label} [${res.notes.join(' ')}]`)
			for (const a of bad) console.log(`     - ${a.name}: ${a.detail}`)
		}
	}
	console.log(`SUMMARY ${passed} passed, ${failed} failed of ${cells.length}`)
	return { passed, failed, failures }
}
