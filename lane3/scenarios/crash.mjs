// G4: a real renderer crash (Page.crash) on the leader. Peers see the member leave and a new
// leader is elected without any timer deciding departure. Bound: the 15 s backstop (G5), which
// is the longest any refresh can take; the observed time is reported.
import {
	assert,
	fmt,
	l3,
	lockTable,
	observerPage,
	q,
	sleep,
	tabulaPage,
	truthOf,
	until,
} from './common.mjs'

export const id = 'crash'
const BOUND_MS = 15000
const ROLE = 'editor'

export async function run(ctx) {
	const { chrome } = ctx
	const ns = 'l3-crash'
	const A = await tabulaPage(ctx, ns)
	await l3(chrome, A, 'runLeader()')
	await until(() => l3(chrome, A, 'state()').then((s) => s.leaderRunning), 5000, 'A leader start')
	await l3(chrome, A, `claim(${q(ROLE)})`)
	await until(
		() => l3(chrome, A, 'state()').then((s) => s.claim?.status === 'claimed'),
		5000,
		'A claim',
	)
	const B = await tabulaPage(ctx, ns)
	await l3(chrome, B, 'runLeader()')
	const C = await tabulaPage(ctx, ns)
	const O = await observerPage(ctx)
	await chrome.activate(O, [A, B, C])
	const epochA = (await l3(chrome, A, 'state()')).epochId
	const epochB = (await l3(chrome, B, 'state()')).epochId
	const before = truthOf(await lockTable(chrome, O, ns), ns, ROLE)
	assert(
		before.leader?.epoch === epochA && before.members.length === 3,
		`setup: leader ${before.leader?.epoch}, members ${before.members.length}`,
	)
	const clientA = before.leader.clientId

	const tCrash = Date.now()
	const crashed = await chrome.crash(A)
	const tCrashed = Date.now() - tCrash
	assert(crashed, 'precondition: Chrome did not report Target.targetCrashed')
	const settled = await until(
		async () => {
			const truth = truthOf(await lockTable(chrome, O, ns), ns, ROLE)
			const sb = await l3(chrome, B, `state(${q(ROLE)})`)
			const sc = await l3(chrome, C, `state(${q(ROLE)})`)
			const gone = (s) =>
				(s.members ?? []).every((m) => m.epochId !== epochA) && (s.members ?? []).length === 2
			return (
				truth.leader?.epoch === epochB &&
				!truth.members.includes(epochA) &&
				gone(sb) &&
				gone(sc) &&
				sb.leaderRunning &&
				sb.leaderOwner?.epochId === epochB &&
				sc.leaderOwner?.epochId === epochB &&
				sb.roleOwners[ROLE].kind === 'vacant' &&
				sc.roleOwners[ROLE].kind === 'vacant'
			)
		},
		BOUND_MS,
		'peers see A leave and B lead',
		25,
	)
	const took = Date.now() - tCrash
	assert(settled && took <= BOUND_MS, `took ${took} ms, bound ${BOUND_MS}`)
	const t = await lockTable(chrome, O, ns)
	const leaked = [...t.held, ...t.pending].filter((l) => l.clientId === clientA)
	assert(leaked.length === 0, `crashed client still has locks: ${JSON.stringify(leaked)}`)
	await chrome.closePage(A)
	await sleep(200)
	return `Page.crash -> Target.targetCrashed=true; A (leader, role owner) gone from B and C member lists, B became leader and role vacant ${fmt(took)} after Page.crash was sent (Target.targetCrashed arrived after ${fmt(tCrashed)}) (bound ${BOUND_MS} ms); 0 locks left by A; no heartbeat or timer involved`
}
