// G3, G11, G15: a really frozen leader (Page.setWebLifecycleState frozen, 20 s), with
// freeze 'keep' and with 'release-leader'.
import {
	assert,
	fmt,
	l3,
	lockTable,
	observerPage,
	sleep,
	tabulaPage,
	truthOf,
	until,
} from './common.mjs'

export const id = 'freeze'
const HOLD_MS = 20000

async function variant(ctx, policy) {
	const { chrome } = ctx
	const ns = `l3-freeze-${policy}`
	const A = await tabulaPage(ctx, ns, { freeze: policy })
	await l3(chrome, A, 'runLeader()')
	await until(() => l3(chrome, A, 'state()').then((s) => s.leaderRunning), 5000, 'A leader start')
	const B = await tabulaPage(ctx, ns, { freeze: policy })
	await l3(chrome, B, 'runLeader()')
	const O = await observerPage(ctx)
	await chrome.activate(O)
	await sleep(300)
	const sA0 = await l3(chrome, A, 'state()')
	const epochA = sA0.epochId
	const epochB = (await l3(chrome, B, 'state()')).epochId
	const table0 = await lockTable(chrome, O, ns)
	const truth0 = truthOf(table0, ns)
	assert(
		truth0.leader?.epoch === epochA,
		`setup: leader lock holder ${truth0.leader?.epoch}, expected A ${epochA}`,
	)
	assert(
		(await chrome.ev(A, 'document.visibilityState')) === 'hidden',
		'precondition: A is not hidden',
	)
	const clientA = truth0.leader.clientId
	const claimA1 = (await l3(chrome, A, 'state()')).log.find((e) => e.k === 'leader-start')?.claimId
	assert(claimA1, 'A leader task has no claimId')

	// --- freeze A for HOLD_MS.
	await chrome.freeze(A)
	const tFreeze = Date.now()
	const leaderHolders = []
	const probeAt = [2000, 8000, 19000]
	let pinged = false
	while (Date.now() - tFreeze < HOLD_MS) {
		await sleep(500)
		const el = Date.now() - tFreeze
		if (!pinged && el > 4000) {
			pinged = true
			await l3(chrome, B, 'sendPing()')
		}
		if (probeAt.length && el >= probeAt[0]) {
			probeAt.shift()
			const truth = truthOf(await lockTable(chrome, O, ns), ns)
			const sb = await l3(chrome, B, 'state()')
			leaderHolders.push({
				el,
				holder: truth.leader?.epoch ?? null,
				members: truth.members.length,
				bRuns: sb.leaderRunning,
			})
		}
	}
	await chrome.resume(A)
	const tResume = Date.now()
	const sA1 = await until(
		async () => {
			const s = await l3(chrome, A, 'state()')
			return s.log.some((e) => e.k === 'resume') && s
		},
		5000,
		'A resume event',
	)
	// Precondition: the freeze event fired, with a measured gap, and no timer ran in between.
	const fz = sA1.log.find((e) => e.k === 'freeze')
	const rs = sA1.log.find((e) => e.k === 'resume')
	assert(fz && rs, `precondition: freeze event ${!!fz}, resume event ${!!rs}`)
	const gap = rs.t - fz.t
	assert(gap >= HOLD_MS - 1000, `precondition: frozen gap only ${gap} ms`)
	assert(
		fz.ticks === rs.ticks,
		`precondition: timers ran while frozen (ticks ${fz.ticks} -> ${rs.ticks})`,
	)

	// --- reads while frozen are unknown (G6): inside the freeze event after the core handled it.
	const fr = sA1.log.find((e) => e.k === 'freeze-reads')
	assert(fr, 'no read taken inside the freeze event')
	assert(
		fr.reads.leader.kind === 'unknown',
		`frozen leader read ${JSON.stringify(fr.reads.leader)}`,
	)
	assert(fr.reads.members === null, `frozen members read ${JSON.stringify(fr.reads.members)}`)
	const pingIn = sA1.log.filter((e) => e.k === 'ping-in')
	const pingFrozen = pingIn.filter((e) => e.frozen)
	for (const p of pingFrozen) {
		assert(
			p.reads.leader.kind === 'unknown' && p.reads.members === null,
			'read inside a frozen channel listener is not unknown',
		)
	}
	const pingClaim = sA1.log.find((e) => e.k === 'ping-claim')
	if (pingFrozen.length)
		assert(pingClaim?.status === 'not-ready', `claim inside frozen listener: ${pingClaim?.status}`)

	// --- policy outcomes.
	const during = leaderHolders
		.map(
			(h) =>
				`${h.el}ms:${h.holder === epochA ? 'A' : h.holder === epochB ? 'B' : (h.holder ?? 'none')}`,
		)
		.join(',')
	const aAbort = sA1.log.find((e) => e.k === 'leader-abort')
	let claims
	if (policy === 'keep') {
		for (const h of leaderHolders)
			assert(h.holder === epochA, `keep: leader lock holder ${h.holder} while A frozen (${during})`)
		for (const h of leaderHolders)
			assert(h.members === 2, `keep: ${h.members} members listed while A frozen`)
		assert(
			leaderHolders.every((h) => h.bRuns === false),
			'keep: B ran the leader task while A was frozen',
		)
		assert(!aAbort, `keep: A's task was aborted (${aAbort?.reason})`)
		const t = truthOf(await lockTable(chrome, O, ns), ns)
		assert(t.leader?.clientId === clientA, 'keep: A lost the leader lock')
		// Hand over by stopping A's registration: B leads with its own claimId.
		await l3(chrome, A, 'stopLeader()')
		const sb = await until(
			async () =>
				(await l3(chrome, B, 'state()')).leaderRunning && (await l3(chrome, B, 'state()')),
			5000,
			'B leads after A stopped',
		)
		const claimB = sb.log.filter((e) => e.k === 'leader-start').at(-1).claimId
		assert(claimB !== claimA1, 'B reused A claimId')
		claims = `A=${claimA1.slice(0, 8)} B=${claimB.slice(0, 8)}`
	} else {
		for (const h of leaderHolders)
			assert(
				h.holder === epochB,
				`release-leader: leader lock holder ${h.holder === epochA ? 'A' : h.holder} while A frozen (${during})`,
			)
		assert(
			leaderHolders.every((h) => h.bRuns === true),
			'release-leader: B is not running the task',
		)
		assert(aAbort?.reason === 'frozen', `release-leader: A abort reason ${aAbort?.reason}`)
		assert(aAbort.t <= fz.t + 100, 'release-leader: A abort was not at freeze')
		assert(sA1.leaderRunning === false, 'release-leader: A still thinks it leads after resume')
		const starts = sA1.log.filter((e) => e.k === 'leader-start').length
		assert(starts === 1, `release-leader: A reran before regaining the lock (${starts} starts)`)
		const sb = await l3(chrome, B, 'state()')
		const claimB = sb.log.find((e) => e.k === 'leader-start').claimId
		// A regains the lock only after B lets go.
		const lockNow = truthOf(await lockTable(chrome, O, ns), ns)
		assert(
			lockNow.leader?.epoch === epochB,
			`release-leader: after resume the holder is ${lockNow.leader?.epoch}`,
		)
		await l3(chrome, B, 'stopLeader()')
		const sa = await until(
			async () => {
				const s = await l3(chrome, A, 'state()')
				return s.leaderRunning && s
			},
			5000,
			'A reruns after regaining the lock',
		)
		const claimA2 = sa.log.filter((e) => e.k === 'leader-start').at(-1).claimId
		assert(
			new Set([claimA1, claimB, claimA2]).size === 3,
			`claimIds not distinct: ${claimA1} ${claimB} ${claimA2}`,
		)
		claims = `A1=${claimA1.slice(0, 8)} B=${claimB.slice(0, 8)} A2=${claimA2.slice(0, 8)} distinct`
	}
	// After resume A refreshes and reads again (no longer unknown).
	const sFinal = await until(
		async () => {
			const s = await l3(chrome, A, 'state()')
			return s.leaderOwner?.kind === 'owned' && s
		},
		8000,
		'A reads known again after resume',
	)
	return `${policy}: freeze event gap ${fmt(gap)} (cdp ${fmt(tResume - tFreeze)}), ticks frozen ${fz.ticks}=${rs.ticks}; holder during freeze [${during}]; frozen reads leader=unknown members=null${pingFrozen.length ? `, channel listener ran while frozen (reads unknown, claim ${pingClaim?.status})` : ', channel listener did not run while frozen (ping delivered at resume)'}; ${aAbort ? `A abort ${aAbort.reason}` : 'A not aborted'}; claimIds ${claims}; reads known after resume ${sFinal.leaderOwner.kind}`
}

export async function run(ctx) {
	const out = []
	for (const policy of ['keep', 'release-leader']) {
		out.push(await variant(ctx, policy))
		for (const page of ctx.pages.splice(0)) await ctx.chrome.closePage(page)
		await sleep(500)
	}
	return out.join(' || ')
}
