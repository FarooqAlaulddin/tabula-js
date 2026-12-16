// G9, G10: a real bfcache round trip (navigate away and back), with held locks and with
// pending shared watchers on a peer's membership lock.
import {
	assert,
	l3,
	lockTable,
	names,
	observerPage,
	q,
	sleep,
	tabulaPage,
	truthOf,
	until,
} from './common.mjs'

export const id = 'bfcache'
const ROLE = 'editor'

async function roundTrip(ctx, ns, withPeer) {
	const { chrome, base } = ctx
	const n = names(ns, ROLE)
	const A = await tabulaPage(ctx, ns)
	await l3(chrome, A, 'runLeader()')
	await until(() => l3(chrome, A, 'state()').then((s) => s.leaderRunning), 5000, 'A leader start')
	await l3(chrome, A, `claim(${q(ROLE)})`)
	await until(
		() => l3(chrome, A, 'state()').then((s) => s.claim?.status === 'claimed'),
		5000,
		'A claim',
	)
	let B = null
	if (withPeer) {
		B = await tabulaPage(ctx, ns)
		await l3(chrome, B, 'runLeader()')
	}
	const O = await observerPage(ctx)
	await chrome.activate(O, B ? [A, B] : [A])
	const sA0 = await l3(chrome, A, 'state()')
	const epochA = sA0.epochId
	const epochB = B ? (await l3(chrome, B, 'state()')).epochId : null
	const table0 = await lockTable(chrome, O, ns)
	const truth0 = truthOf(table0, ns, ROLE)
	const clientA = truth0.leader?.clientId
	assert(
		truth0.leader?.epoch === epochA && truth0.role?.epoch === epochA,
		'setup: A does not hold leader and role',
	)
	// G10 precondition: A really has pending shared watchers on the peer's membership lock.
	const watchers = table0.pending.filter(
		(l) => l.clientId === clientA && l.mode === 'shared' && l.name.startsWith(n.member),
	)
	if (withPeer) {
		assert(
			watchers.length >= 1 && watchers.some((w) => w.name === n.member + epochB),
			`precondition: A has no pending shared watcher on B's membership lock (${JSON.stringify(watchers)})`,
		)
	} else assert(watchers.length === 0, 'alone: unexpected watchers')
	const heldByA = table0.held.filter((l) => l.clientId === clientA).length

	// --- away
	await chrome.bfcacheAway(A, `${base}/away.html`)
	const tAway = Date.now()
	let peerFacts = ''
	if (withPeer) {
		await until(
			async () => {
				const t = truthOf(await lockTable(chrome, O, ns), ns, ROLE)
				const sb = await l3(chrome, B, 'state()')
				return (
					t.leader?.epoch === epochB &&
					!t.members.includes(epochA) &&
					sb.leaderRunning &&
					(sb.members ?? []).every((m) => m.epochId !== epochA) &&
					sb.leaderOwner?.epochId === epochB
				)
			},
			10000,
			'B sees A leave and the leader move',
		)
		const sb = await l3(chrome, B, `state(${q(ROLE)})`)
		assert(
			sb.roleOwners[ROLE].kind === 'vacant',
			`B reads role ${JSON.stringify(sb.roleOwners[ROLE])} after A left`,
		)
		peerFacts = `B saw A leave and became leader ${Date.now() - tAway}ms after navigation`
	}
	// The locks are released at pagehide; the navigation commits a moment after Page.navigate returns.
	await until(
		async () => !truthOf(await lockTable(chrome, O, ns), ns, ROLE).members.includes(epochA),
		10000,
		'A membership released',
	)
	const away = truthOf(await lockTable(chrome, O, ns), ns, ROLE)
	const tableAway = await lockTable(chrome, O, ns)
	assert(
		tableAway.held.every((l) => l.clientId !== clientA),
		'A still holds locks while in the bfcache',
	)
	assert(!away.members.includes(epochA), 'A membership lock still held after pagehide')
	assert(
		tableAway.held.every((l) => !l.name.includes(epochA)) &&
			tableAway.pending.every((l) => l.clientId !== clientA),
		'A locks or requests remain while in the bfcache',
	)

	// --- back
	await chrome.bfcacheBack(A)
	const back = await until(
		async () => {
			const s = await l3(chrome, A, 'state()')
			const shows = s.log.filter((e) => e.k === 'pageshow')
			return (
				shows.length >= 1 && s.log.some((e) => e.k === 'restored') && s.status === 'active' && s
			)
		},
		12000,
		'A restored and active',
	)
	const nrr = await chrome.ev(
		A,
		"JSON.stringify(performance.getEntriesByType('navigation')[0]?.notRestoredReasons ?? null)",
	)
	const hides = back.log.filter((e) => e.k === 'pagehide')
	const shows = back.log.filter((e) => e.k === 'pageshow')
	assert(
		hides.at(-1)?.persisted === true && shows.at(-1)?.persisted === true,
		`precondition: pagehide persisted ${JSON.stringify(hides.map((e) => e.persisted))}, pageshow persisted ${JSON.stringify(shows.map((e) => e.persisted))}`,
	)
	assert(nrr === 'null', `precondition: notRestoredReasons ${nrr}`)
	// G9
	assert(back.epochId && back.epochId !== epochA, `no new epoch (${back.epochId})`)
	const pagehideAt = hides.at(-1).t
	const statusSeq = back.log
		.filter((e) => e.k === 'status' && e.t >= pagehideAt - 5)
		.map((e) => e.status)
	assert(
		statusSeq.join('>') === 'suspended>initializing>active',
		`status sequence ${statusSeq.join('>')}`,
	)
	const iActive = back.log.findLastIndex((e) => e.k === 'status' && e.status === 'active')
	const iRestored = back.log.findLastIndex((e) => e.k === 'restored')
	assert(iRestored > iActive, "'restored' not emitted after active")
	assert(
		back.handles[ROLE] === 'suspended',
		`role handle ended with ${back.handles[ROLE]}, expected suspended`,
	)
	const abort = back.log.find((e) => e.k === 'leader-abort' && e.t >= pagehideAt - 5)
	assert(
		abort?.reason === 'suspended',
		`leader task abort reason ${abort?.reason}, expected suspended`,
	)
	assert(back.roleOwners && true, 'state')
	// The old epoch never acts after pagehide: no post, lock request or leader start under it.
	const lateOld = back.log.filter(
		(e) =>
			e.t > pagehideAt && e.ep === epochA && ['post', 'lock-request', 'leader-start'].includes(e.k),
	)
	assert(
		lateOld.length === 0,
		`old epoch acted after pagehide: ${lateOld.map((e) => `${e.k} ${e.name ?? ''}`).join('; ')}`,
	)
	// Nothing on the wire from the old epoch after pagehide, seen by every peer.
	let lateMsgs = 0
	let seenOld = 0
	if (withPeer) {
		await sleep(1500)
		const sb = await l3(chrome, B, 'state()')
		for (const e of sb.incoming) {
			if (e.message?.e !== epochA) continue
			seenOld += 1
			if (e.t > pagehideAt + 250) lateMsgs += 1
		}
		assert(lateMsgs === 0, `${lateMsgs} message(s) carried the old epoch id after pagehide`)
		// The new epoch is a member again, and not the leader (B is).
		await until(
			async () => {
				const s = await l3(chrome, B, 'state()')
				return (s.members ?? []).some((m) => m.epochId === back.epochId)
			},
			8000,
			'B lists the restored epoch',
		)
		const t = truthOf(await lockTable(chrome, O, ns), ns, ROLE)
		assert(t.leader?.epoch === epochB, `leader after restore ${t.leader?.epoch}`)
		assert(t.members.includes(back.epochId), 'restored epoch holds no membership lock')
	}
	return `${withPeer ? 'with peer' : 'alone'}: pagehide persisted=true, pageshow persisted=true, notRestoredReasons=null; A held ${heldByA} lock(s)${withPeer ? ` + ${watchers.length} pending shared watcher(s)` : ''} at navigation, 0 left in cache${peerFacts ? `; ${peerFacts}` : ''}; epoch ${epochA.slice(0, 6)} -> ${back.epochId.slice(0, 6)}; status ${statusSeq.join('>')}, restored after active; role handle=suspended, task abort=suspended; ${withPeer ? `old-epoch messages seen by B ${seenOld}, after pagehide ${lateMsgs}` : 'no old-epoch post/lock request after pagehide'}`
}

export async function run(ctx) {
	const out = []
	out.push(await roundTrip(ctx, 'l3-bfc-peer', true))
	for (const page of ctx.pages.splice(0)) await ctx.chrome.closePage(page)
	await sleep(500)
	out.push(await roundTrip(ctx, 'l3-bfc-alone', false))
	return out.join(' || ')
}
