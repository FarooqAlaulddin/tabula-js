// Consumer scenario T5f (CONSUMER-THREAD.md): under release-leader the leader task streams
// SSE ids from the local server and relays them; the leader is frozen over CDP while events
// keep arriving, a peer takes over from its last applied id, the old leader resumes. Every
// tab applies strictly increasing, gap-free ids; the old leader's stream closed at abort.
import { assert, fmt, l3, observerPage, sleep, tabulaPage, until } from './common.mjs'

export const id = 't5f-handover'

/** The same scenario with the consumer from docs/recipes/leader-connection.ts. */
export const recipe = { id: 't5f-recipe', run: (ctx) => runWith(ctx, 'recipe') }
const EVENTS = 150
const EVERY_MS = 100
const FREEZE_MS = 6000

export const run = (ctx) => runWith(ctx, 'harness')

async function runWith(ctx, consumer) {
	const { chrome, base } = ctx
	const ns = `l3-t5f-${consumer}`
	const start = consumer === 'recipe' ? 'recipeStart()' : 'streamStart()'
	const ctl = (qs) => fetch(`${base}/sse-ctl?${qs}`).then((r) => r.json())
	const stats = () => fetch(`${base}/sse-stats`).then((r) => r.json())
	await ctl('cmd=reset')
	const opts = { freeze: 'release-leader' }
	const A = await tabulaPage(ctx, ns, opts)
	await l3(chrome, A, start)
	await until(() => l3(chrome, A, 'state()').then((s) => s.leaderRunning), 5000, 'A stream start')
	const B = await tabulaPage(ctx, ns, opts)
	await l3(chrome, B, start)
	const C = await tabulaPage(ctx, ns, opts)
	await l3(chrome, C, start)
	const O = await observerPage(ctx)
	await chrome.activate(O)
	await sleep(300)
	const epochA = (await l3(chrome, A, 'state()')).epochId
	assert(
		(await chrome.ev(A, 'document.visibilityState')) === 'hidden',
		'precondition: A not hidden',
	)
	await ctl(`cmd=start&n=${EVENTS}&ms=${EVERY_MS}`)
	await until(
		async () => (await l3(chrome, C, 'streamState()')).applied.length >= 15,
		8000,
		'events flowing to C',
	)

	await chrome.freeze(A)
	const tFreeze = Date.now()
	const latestAtFreeze = (await stats()).latest
	// B or C takes the stream while A is frozen and events keep arriving.
	const successor = await until(
		async () => {
			for (const [name, page] of [
				['B', B],
				['C', C],
			])
				if ((await l3(chrome, page, 'streamState()')).streamOpen) return { name, page }
			return null
		},
		8000,
		'a peer to take the stream',
		50,
	)
	const tTaken = Date.now() - tFreeze
	await sleep(Math.max(0, FREEZE_MS - (Date.now() - tFreeze)))
	await chrome.resume(A)
	const sA = await until(
		async () => {
			const s = await l3(chrome, A, 'state()')
			return s.log.some((e) => e.k === 'resume') && s
		},
		5000,
		'A resume',
	)
	const fz = sA.log.find((e) => e.k === 'freeze')
	const rs = sA.log.find((e) => e.k === 'resume')
	assert(
		fz && rs && rs.t - fz.t >= FREEZE_MS - 500,
		`precondition: freeze event ${!!fz}, gap ${rs && fz ? rs.t - fz.t : '?'} ms`,
	)
	const latestAtResume = (await stats()).latest
	assert(
		latestAtResume > latestAtFreeze + 20,
		`precondition: events did not keep arriving while frozen (${latestAtFreeze} -> ${latestAtResume})`,
	)
	const aClosed = sA.log.find((e) => e.k === 'stream-closed')
	// The harness consumer records the abort reason; the recipe closes in its abort handler,
	// so its evidence is that A's stream closed at the freeze event (below).
	if (consumer === 'harness')
		assert(aClosed?.reason === 'frozen', `A stream-closed reason ${aClosed?.reason}`)
	else assert(aClosed, 'A stream was never closed')
	assert(aClosed.t <= fz.t + 100, 'A stream was not closed at the freeze')

	// Let the stream finish, then compare every tab with the server log.
	await until(async () => !(await stats()).running, 40000, 'server stream to finish', 250)
	const final = (await stats()).latest
	assert(final === EVENTS, `server produced ${final} events, expected ${EVENTS}`)
	const tabs = { A, B, C }
	await until(
		async () => {
			for (const page of Object.values(tabs)) {
				const s = await l3(chrome, page, 'streamState()')
				if (s.applied.at(-1) !== final) return false
			}
			return true
		},
		15000,
		`every tab to apply event ${final}`,
		200,
	).catch(async (error) => {
		const lasts = {}
		for (const [n, page] of Object.entries(tabs))
			lasts[n] = (await l3(chrome, page, 'streamState()')).applied.at(-1)
		throw new Error(`${error.message}; last applied ${JSON.stringify(lasts)}`)
	})
	const per = {}
	for (const [name, page] of Object.entries(tabs)) {
		const s = await l3(chrome, page, 'streamState()')
		const ids = s.applied
		for (let i = 1; i < ids.length; i++)
			assert(
				ids[i] === ids[i - 1] + 1,
				`${name}: ids not gap-free and strictly increasing at ${ids[i - 1]} -> ${ids[i]}`,
			)
		assert(ids[0] >= 1 && ids.at(-1) === final, `${name}: range ${ids[0]}..${ids.at(-1)}`)
		assert(new Set(ids).size === ids.length, `${name}: duplicate applied`)
		per[name] = `${ids.length} ids ${ids[0]}..${ids.at(-1)} dropped ${s.dropped}`
		if (name !== 'A') assert(ids[0] === 1 || ids[0] <= 20, `${name} first id ${ids[0]}`)
	}
	// Server side: A's connection closed before the successor's connection started.
	const st = await stats()
	const conns = st.conns
	const connA = conns.filter((c) => c.label.startsWith(epochA))
	assert(
		connA.length >= 1 && connA.every((c) => c.closedAt !== null),
		`A's SSE connection(s) not closed: ${JSON.stringify(connA)}`,
	)
	const succ = conns.filter((c) => !c.label.startsWith(epochA) && c.openedAt >= fz.t - 50)
	assert(succ.length >= 1, 'no successor connection recorded')
	assert(
		connA[0].closedAt <= fz.t + 200,
		`A's connection closed ${connA[0].closedAt - fz.t} ms after the freeze event`,
	)
	assert(
		succ[0].after >= 1,
		`successor started from cursor ${succ[0].after}, not from its last applied id`,
	)
	const open = conns.filter((c) => c.closedAt === null).length
	return `A frozen ${fmt(rs.t - fz.t)} (freeze event, ticks ${fz.ticks}=${rs.ticks}) while server went ${latestAtFreeze} -> ${latestAtResume} of ${EVENTS}; A stream closed${consumer === 'harness' ? ` with reason ${aClosed.reason}` : ''} ${aClosed.t - fz.t}ms after freeze (server saw close ${connA[0].closedAt - fz.t}ms after); ${successor.name} took the stream ${fmt(tTaken)} after freeze from cursor ${succ[0].after}; applied A ${per.A}; B ${per.B}; C ${per.C}; server conns ${conns.length}, still open ${open}`
}
