// Lane 4: docs/SAFARI-CHECKLIST.md on real Safari through safaridriver.
// usage: node lane4/run.mjs [group...]   groups: locks channel release bfcache popup hidden
// Safari runs visible; do not use it during a run. Needs remote automation enabled
// (`sudo safaridriver --enable`, or Develop > Allow Remote Automation).
// The private-window domain check cannot be automated (WebDriver opens no private window).
import { Safari, sleep, startServers } from './safari.mjs'

const ROLE = 'editor'
const q = (v) => JSON.stringify(v)
const results = []
const record = (group, item, state, detail) => {
	results.push({ group, item, state, detail })
	console.log(`${state} ${group} ${item} [${detail}]`)
}

async function until(fn, ms, what, every = 50) {
	const t0 = Date.now()
	let last
	while (Date.now() - t0 < ms) {
		try {
			last = await fn()
			if (last) return last
		} catch (error) {
			last = error
		}
		await sleep(every)
	}
	throw new Error(
		`timeout (${ms} ms) waiting for ${what}${last instanceof Error ? `: ${last.message}` : ''}`,
	)
}

const ownerEpoch = (o) => (o?.kind === 'owned' ? o.epochId : null)
const epochs = (s) => (s.members ?? []).map((m) => m.epochId).sort()

/** Context: one Safari session, a home tab that is never closed, and per-group tabs. */
function context(safari, srv) {
	const open = []
	const ctx = {
		safari,
		srv,
		async tab(ns, options = {}, query = '') {
			const h = await safari.newTab(`${srv.base}/harness.html${query ? `?${query}` : ''}`)
			open.push(h)
			await until(() => safari.ev(h, "typeof l3 === 'object'"), 10000, 'harness script')
			await safari.ev(h, `l3.create(${q({ namespace: ns, ...options })})`)
			await safari.ev(h, 'l3.ready()')
			return h
		},
		st: (h, role = ROLE) => safari.ev(h, `l3.state(${q(role)})`),
		async table(h, ns) {
			return safari.ev(
				h,
				`navigator.locks.query().then(r => {
					const keep = (l) => l.name.includes(${q(`:${ns}:`)})
					const pick = (l) => ({ name: l.name, mode: l.mode, clientId: l.clientId })
					return { held: r.held.filter(keep).map(pick), pending: r.pending.filter(keep).map(pick) }
				})`,
			)
		},
		async close(h) {
			await safari.closeTab(h)
			open.splice(open.indexOf(h), 1)
		},
		async cleanup() {
			const live = new Set(await safari.handles())
			for (const h of [...open]) if (live.has(h)) await ctx.close(h)
			open.length = 0
			// Popups opened by the page are not in `open`; close everything but home.
			for (const h of await safari.handles()) if (h !== ctx.home) await safari.closeTab(h)
			await safari.use(ctx.home)
		},
	}
	return ctx
}

const memberPrefix = (ns) => `tabula-js:v2:${ns}:t:`
const leaderName = (ns) => `tabula-js:v1:${ns}:leader`

// --- A1, A3, A20, leader close ---------------------------------------------------------
async function locks(ctx) {
	const { safari } = ctx
	const ns = 'l4-locks'
	const A = await ctx.tab(ns)
	const B = await ctx.tab(ns)
	const C = await ctx.tab(ns)
	for (const h of [A, B, C]) await safari.ev(h, 'l3.runLeader()')
	const eA = (await ctx.st(A)).epochId
	const eB = (await ctx.st(B)).epochId
	const eC = (await ctx.st(C)).epochId
	await until(async () => epochs(await ctx.st(C)).length === 3, 5000, 'three members')

	{
		const t = await ctx.table(C, ns)
		const members = t.held.filter(
			(l) => l.name.startsWith(memberPrefix(ns)) && l.mode === 'exclusive',
		)
		const clients = new Set(members.map((l) => l.clientId))
		const leaders = t.held.filter((l) => l.name === leaderName(ns))
		const watchers = t.pending.filter(
			(l) => l.mode === 'shared' && l.name.startsWith(memberPrefix(ns)),
		)
		const ok =
			members.length === 3 &&
			clients.size === 3 &&
			members.every((l) => l.clientId) &&
			leaders.length === 1 &&
			watchers.length > 0
		record(
			'locks',
			'A1 lock table',
			ok ? 'PASS' : 'FAIL',
			`membership locks ${members.length} (distinct non-empty clientIds ${clients.size}), leader holders ${leaders.length}, pending shared watchers ${watchers.length}`,
		)
	}

	// A3, G4: close B; C drops it within a second.
	{
		const t0 = await safari.ev(C, 'Date.now()')
		await ctx.close(B)
		const s = await until(
			async () => {
				const s = await ctx.st(C)
				return !epochs(s).includes(eB) && s
			},
			15000,
			'C drops B',
		)
		const drop = s.log.find((e) => e.k === 'members' && e.t >= t0 && !e.ids.includes(eB))
		const ms = drop ? drop.t - t0 : null
		const t = await ctx.table(C, ns)
		const lockLeft = t.held.some((l) => l.name === memberPrefix(ns) + eB)
		const ok = ms !== null && ms <= 1000 && !lockLeft
		record(
			'locks',
			'A3 close drops member',
			ok ? 'PASS' : 'FAIL',
			`C dropped B ${ms}ms after the close command was sent; membership lock left: ${lockLeft}`,
		)
	}

	// A20: navigate a member to another origin, then within the origin; no phantom member.
	for (const [label, url] of [
		['other origin', `${ctx.srv.otherBase}/`],
		['same origin', `${ctx.srv.base}/away.html`],
	]) {
		const D = await ctx.tab(ns)
		const eD = (await ctx.st(D)).epochId
		await until(async () => epochs(await ctx.st(C)).includes(eD), 5000, 'C lists D')
		const t0 = await safari.ev(C, 'Date.now()')
		await safari.navigate(D, url)
		const s = await until(
			async () => {
				const s = await ctx.st(C)
				return !epochs(s).includes(eD) && s
			},
			15000,
			`C drops D (${label})`,
		)
		const drop = s.log.find((e) => e.k === 'members' && e.t >= t0 && !e.ids.includes(eD))
		const t = await ctx.table(C, ns)
		const lockMembers = t.held
			.filter((l) => l.name.startsWith(memberPrefix(ns)) && l.mode === 'exclusive')
			.map((l) => l.name.slice(memberPrefix(ns).length))
			.sort()
		const live = [eA, eC].sort()
		const ok = epochs(s).join() === live.join() && lockMembers.join() === live.join()
		record(
			'locks',
			`A20 navigate (${label})`,
			ok ? 'PASS' : 'FAIL',
			`C dropped D ${drop ? drop.t - t0 : '?'}ms after navigation; C lists ${epochs(s).length} members, lock table ${lockMembers.length}, open tabs with an instance 2`,
		)
		await ctx.close(D)
	}

	// Leader close: exactly one successor; never two holders of the leader lock.
	{
		const sC = await ctx.st(C)
		const leader = ownerEpoch(sC.leaderOwner)
		const [L, other, eOther] = leader === eA ? [A, C, eC] : [C, A, eA]
		await ctx.close(L)
		let maxHolders = 0
		const s = await until(
			async () => {
				const t = await ctx.table(other, ns)
				maxHolders = Math.max(maxHolders, t.held.filter((l) => l.name === leaderName(ns)).length)
				const s = await ctx.st(other)
				return ownerEpoch(s.leaderOwner) === eOther && s
			},
			20000,
			'successor leader',
		)
		const ok = maxHolders <= 1 && ownerEpoch(s.leaderOwner) === eOther
		record(
			'locks',
			'leader close',
			ok ? 'PASS' : 'FAIL',
			`leader ${leader === eA ? 'A' : 'C'} closed; the remaining tab became leader; max leader-lock holders seen ${maxHolders}`,
		)
	}
}

// --- A12 -------------------------------------------------------------------------------
async function channel(ctx) {
	const { safari } = ctx
	const ns = 'l4-channel'
	const A = await ctx.tab(ns)
	const B = await ctx.tab(ns)
	const C = await ctx.tab(ns)
	await until(async () => epochs(await ctx.st(A)).length === 3, 5000, 'three members')
	const N = 50
	await safari.ev(A, `(() => { for (let i = 0; i < ${N}; i++) l3.sendPing() })()`)
	const seq = async (h) => {
		const s = await ctx.st(h)
		return s.incoming
			.map((e) => JSON.stringify(e.message))
			.filter((m) => m.includes('"ping"'))
			.map((m) => Number(/"n":(\d+)/.exec(m)?.[1]))
	}
	const want = Array.from({ length: N }, (_, i) => i + 1).join()
	for (const [name, h] of [
		['B', B],
		['C', C],
	]) {
		// Wait for the burst, then a little longer, so a duplicate would also show.
		await until(async () => (await seq(h)).length >= N, 10000, `${name} receives ${N}`).catch(
			() => {},
		)
		await sleep(300)
		const got = await seq(h)
		record(
			'channel',
			`A12 burst to ${name}`,
			got.join() === want ? 'PASS' : 'FAIL',
			`${got.length} of ${N} received, in order and once: ${got.join() === want}`,
		)
	}
}

// --- A27, G5 ---------------------------------------------------------------------------
async function release(ctx) {
	const { safari } = ctx
	const ns = 'l4-release'
	const A = await ctx.tab(ns)
	const B = await ctx.tab(ns)
	const eA = (await ctx.st(A)).epochId
	const times = []
	let failures = 0
	for (let i = 0; i < 20; i++) {
		await safari.ev(A, `l3.claim(${q(ROLE)})`)
		await until(async () => (await ctx.st(A)).claim?.status === 'claimed', 5000, 'A claim')
		await until(async () => ownerEpoch((await ctx.st(B)).roleOwners[ROLE]) === eA, 5000, 'B sees A')
		const t0 = await safari.ev(A, 'Date.now()')
		await safari.ev(A, `l3.release(${q(ROLE)})`)
		try {
			const t1 = await until(
				async () => {
					const r = await safari.ev(B, `[l3.state(${q(ROLE)}).roleOwners[${q(ROLE)}], Date.now()]`)
					return r[0] === null || r[0]?.kind !== 'owned' ? r[1] : null
				},
				20000,
				'B reads vacant',
				20,
			)
			times.push(t1 - t0)
			if (t1 - t0 > 1000) failures += 1
		} catch {
			failures += 1
			times.push(null)
		}
	}
	const ok = failures === 0
	const vals = times.filter((t) => t !== null)
	record(
		'release',
		'A27 release seen vacant within 1 s, x20',
		ok ? 'PASS' : 'FAIL',
		`${20 - failures}/20 within 1000ms; ms min ${Math.min(...vals)} max ${Math.max(...vals)} (includes the WebDriver tab switch)`,
	)
}

// --- G9, G10 ---------------------------------------------------------------------------
async function bfcache(ctx) {
	const { safari } = ctx
	const ns = 'l4-bfcache'
	const A = await ctx.tab(ns)
	const B = await ctx.tab(ns)
	await safari.ev(A, `l3.claim(${q(ROLE)})`)
	await until(async () => (await ctx.st(A)).claim?.status === 'claimed', 5000, 'A claim')
	const eA = (await ctx.st(A)).epochId
	await safari.navigate(A, `${ctx.srv.base}/away.html`)
	// G10: while A is away, B's claim succeeds.
	const t0 = Date.now()
	await safari.ev(B, `l3.claim(${q(ROLE)})`)
	let claimed = false
	try {
		await until(async () => (await ctx.st(B)).claim?.status === 'claimed', 20000, 'B claim')
		claimed = true
	} catch {}
	record(
		'bfcache',
		'G10 claim while away',
		claimed ? 'PASS' : 'FAIL',
		claimed
			? `B claimed the role ${Date.now() - t0}ms after A navigated away`
			: 'B could not claim the role',
	)
	await safari.back(A)
	await until(async () => safari.ev(A, "typeof l3 === 'object'"), 10000, 'A back')
	const s = await ctx.st(A)
	const show = s.log.filter((e) => e.k === 'pageshow').at(-1)
	const restored = s.epochId !== null && show?.persisted === true
	record(
		'bfcache',
		'G9 restored from bfcache',
		'RECORD',
		restored
			? 'pageshow persisted=true'
			: `not restored (pageshow ${show ? `persisted=${show.persisted}` : 'not logged: page reloaded'})`,
	)
	if (restored) {
		const s2 = await until(
			async () => {
				const s = await ctx.st(A)
				return s.status === 'active' && s
			},
			10000,
			'A active after restore',
		)
		const ok =
			s2.epochId !== eA &&
			ownerEpoch(s2.roleOwners[ROLE]) !== s2.epochId &&
			s2.handles[ROLE] !== null
		record(
			'bfcache',
			'G9 new epoch, active, role not held',
			ok ? 'PASS' : 'FAIL',
			`epoch changed ${s2.epochId !== eA}, status ${s2.status}, role owner is A ${ownerEpoch(s2.roleOwners[ROLE]) === s2.epochId}, old handle reason ${s2.handles[ROLE]}`,
		)
	}
}

// --- G17, G18 --------------------------------------------------------------------------
async function popup(ctx) {
	const { safari } = ctx
	const ns = 'l4-popup'
	const A = await ctx.tab(ns)
	const B = await ctx.tab(ns)
	const url = `harness.html?auto=${ROLE}&ns=${ns}`
	// configureOpen resets the result to 'idle', so a stale result is never read as the new one.
	const result = async (h, ms = 15000) =>
		until(
			async () => {
				const o = (await ctx.st(h)).open
				return o !== 'pending' && o !== 'idle' && o
			},
			ms,
			'open result',
		)
	const lastActivation = async (h) => {
		const opens = (await ctx.st(h)).opens
		return JSON.stringify(opens.at(-1)?.activation ?? null)
	}

	// Outside a click: from a timer 7 s after the last driver call, so no transient activation
	// is current (a WebDriver script call itself may count as activation in Safari).
	const before = (await safari.handles()).length
	await safari.ev(A, `l3.configureOpen('other-role', ${q(url.replace(ROLE, 'other-role'))}, 3000)`)
	await safari.ev(A, 'l3.openAfter(7000)')
	const r0 = await result(A, 20000)
	await sleep(500)
	const extra = (await safari.handles()).length - before
	record(
		'popup',
		'G17 open outside a click',
		r0.status === 'blocked' && extra === 0 ? 'PASS' : 'RECORD',
		`an automation session does not apply Safari's default popup blocking, so 'blocked' is checked by hand in lane 5; timer call, activation at call ${await lastActivation(A)}; result ${r0.status ?? JSON.stringify(r0)}, new windows ${extra}, nothing pending: ${(await ctx.st(A)).open !== 'pending'}`,
	)
	for (const h of await safari.handles())
		if (![ctx.home, A, B].includes(h)) await safari.closeTab(h)

	// From a real click.
	await safari.ev(A, `l3.configureOpen(${q(ROLE)}, ${q(url)}, 10000)`)
	await safari.click(A, '#open')
	const r1 = await result(A)
	const popupHandle = (await safari.handles()).find((h) => ![ctx.home, A, B].includes(h))
	record(
		'popup',
		'G17 open from a click',
		r1.status === 'opened' ? 'PASS' : 'FAIL',
		`activation at call ${await lastActivation(A)}; result ${r1.status ?? JSON.stringify(r1)}, popup window ${popupHandle ? 'present' : 'absent'}`,
	)
	if (r1.status !== 'opened' || !popupHandle) return

	// G18: again from the opener, from a click; then from a tab without the WindowProxy.
	// A click reaches only a tab whose window has focus, and a popup behind it is what
	// focus() has to bring back. The popup is moved aside so it does not cover the opener.
	await safari.place(popupHandle, { x: 1100, y: 60, width: 640, height: 520 })
	const behind = async (h) => {
		await safari.focusWindow(h, popupHandle)
		await until(async () => safari.ev(h, 'document.hasFocus()'), 5000, 'opener window focused')
	}
	await behind(A)
	await safari.ev(A, `l3.configureOpen(${q(ROLE)}, ${q(url)}, 10000)`)
	const tClick = await safari.ev(A, 'Date.now()')
	await safari.click(A, '#open')
	const r2 = await result(A)
	await sleep(500)
	const sP = await ctx.st(popupHandle) // switching to the popup brings it to the front: read events before now
	const focusAfter = sP.log.filter(
		(e) =>
			e.t >= tClick &&
			e.t < sP.now - 50 &&
			(e.k === 'win-focus' || (e.k === 'visibility' && e.v === 'visible')),
	)
	record(
		'popup',
		'G18 second open from the opener',
		r2.status === 'focused' ? 'PASS' : 'FAIL',
		`result ${r2.status ?? JSON.stringify(r2)}; popup focus or visible event after the call (before the driver switched to it): ${focusAfter.length ? focusAfter.map((e) => e.k).join(',') : 'none'}`,
	)
	const req0 = sP.log.filter((e) => e.k === 'focus-request').length
	await behind(B)
	await safari.ev(B, `l3.configureOpen(${q(ROLE)}, ${q(url)}, 10000)`)
	await safari.click(B, '#open')
	const r3 = await result(B)
	const req = await until(
		async () => {
			const n = (await ctx.st(popupHandle)).log.filter((e) => e.k === 'focus-request').length - req0
			return n > 0 && n
		},
		5000,
		'focus-request',
	).catch(() => 0)
	record(
		'popup',
		'G18 open from another tab',
		r3.status === 'already-open' && req > 0 ? 'PASS' : 'FAIL',
		`result ${r3.status ?? JSON.stringify(r3)}, focus-request at the owner ${req}`,
	)
}

// --- G3, G11 ---------------------------------------------------------------------------
async function hidden(ctx) {
	const { safari } = ctx
	const ns = 'l4-hidden'
	const HOLD = 8 * 60 * 1000 + 5000
	const A = await ctx.tab(ns)
	await safari.ev(A, 'l3.runLeader()')
	await until(async () => (await ctx.st(A)).leaderRunning, 5000, 'A leader')
	await safari.ev(A, `l3.claim(${q(ROLE)})`)
	await until(async () => (await ctx.st(A)).claim?.status === 'claimed', 5000, 'A claim')
	const B = await ctx.tab(ns)
	await safari.ev(B, 'l3.runLeader()')
	const C = await ctx.tab(ns) // the foreground tab for the whole hold
	const eA = (await ctx.st(A)).epochId
	const eB = (await ctx.st(B)).epochId
	await until(async () => epochs(await ctx.st(C)).length === 3, 5000, 'three members')
	const t0 = await safari.ev(C, 'Date.now()')
	const problems = []
	let samples = 0
	while ((await safari.ev(C, 'Date.now()')) - t0 < HOLD) {
		await sleep(30000)
		const s = await ctx.st(C)
		samples += 1
		const ids = epochs(s)
		if (!ids.includes(eA) || !ids.includes(eB))
			problems.push(`sample ${samples}: members ${ids.length}`)
		if (ownerEpoch(s.leaderOwner) !== eA) problems.push(`sample ${samples}: leader not A`)
		if (ownerEpoch(s.roleOwners[ROLE]) !== eA) problems.push(`sample ${samples}: role not A`)
	}
	const sC = await ctx.st(C)
	const changes = sC.log.filter((e) => e.t >= t0 && e.k === 'leader-change').length
	const sA = await ctx.st(A) // brings A to the front: read its log up to now
	const sB = await ctx.st(B)
	const hiddenThrough = (s) => {
		const vis = s.log.filter((e) => e.k === 'visibility')
		const lastBefore = vis.filter((e) => e.t <= t0).at(-1)
		const during = vis.filter((e) => e.t > t0 && e.t < t0 + HOLD)
		return lastBefore?.v === 'hidden' && during.length === 0
	}
	const fr = (s) =>
		['freeze', 'resume']
			.map((k) => `${k} ${s.log.filter((e) => e.k === k && e.t >= t0).length}`)
			.join(' ')
	const ok = problems.length === 0 && changes === 0 && hiddenThrough(sA) && hiddenThrough(sB)
	record(
		'hidden',
		'G3 hidden member and leader 8 min',
		ok ? 'PASS' : 'FAIL',
		`${samples} samples every 30s from the front tab; A and B hidden throughout: ${hiddenThrough(sA)}/${hiddenThrough(sB)}; leader changes seen ${changes}; ${problems.slice(0, 3).join('; ') || 'members, leader and role stable'}`,
	)
	record('hidden', 'G11 freeze events in Safari', 'RECORD', `A: ${fr(sA)}; B: ${fr(sB)}`)
}

const groups = { locks, channel, release, bfcache, popup, hidden }
const chosen = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(groups)
const srv = await startServers()
const safari = new Safari()
let exit = 0
try {
	await safari.launch()
	console.log(
		`safari ${safari.caps.browserVersion} macOS ${safari.caps['safari:platformVersion']} server ${srv.base} other ${srv.otherBase}`,
	)
	const ctx = context(safari, srv)
	ctx.home = (await safari.handles())[0]
	await safari.navigate(ctx.home, `${srv.base}/away.html`)
	for (const name of chosen) {
		const t0 = Date.now()
		try {
			await groups[name](ctx)
		} catch (error) {
			record(name, 'group error', 'FAIL', error.message)
		}
		console.log(`  (${name} ${Math.round((Date.now() - t0) / 1000)}s)`)
		await ctx.cleanup().catch((e) => console.log(`cleanup: ${e.message}`))
	}
	record(
		'domains',
		'private window',
		'MANUAL',
		'WebDriver cannot open a private window; checked by hand in lane 5',
	)
} finally {
	await safari.quit()
	await srv.close()
}
const failed = results.filter((r) => r.state === 'FAIL').length
const passed = results.filter((r) => r.state === 'PASS').length
console.log(
	`SUMMARY ${passed} passed, ${failed} failed, ${results.filter((r) => r.state === 'RECORD').length} recorded, ${results.filter((r) => r.state === 'MANUAL').length} manual`,
)
if (failed) exit = 1
process.exit(exit)
