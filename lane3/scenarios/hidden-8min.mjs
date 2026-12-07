// G3: a leader tab and a member tab hidden for 8 real minutes stay listed; nothing times out.
// Hidden how: Target.activateTarget on a third (observer) tab, which makes Chrome headless
// report the other tabs as visibilityState 'hidden' (checked in the page, not assumed).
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

export const id = 'hidden-8min'
const HOLD_MS = 8 * 60 * 1000 + 5000
const SAMPLE_MS = 30000
const ROLE = 'editor'

const spacing = (stamps) => {
	const gaps = stamps.slice(1).map((t, i) => t - stamps[i])
	if (!gaps.length) return null
	return {
		n: gaps.length,
		min: Math.min(...gaps),
		max: Math.max(...gaps),
		mean: gaps.reduce((a, b) => a + b, 0) / gaps.length,
	}
}

export async function run(ctx) {
	const { chrome } = ctx
	const ns = 'l3-hidden'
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
	const O = await observerPage(ctx) // created last: the foreground tab
	await chrome.activate(O)
	await sleep(500)
	const epochA = (await l3(chrome, A, 'state()')).epochId
	const epochB = (await l3(chrome, B, 'state()')).epochId

	// Precondition 1: both really hidden, in the page.
	const vis = async () => ({
		A: await chrome.ev(A, 'document.visibilityState'),
		B: await chrome.ev(B, 'document.visibilityState'),
		O: await chrome.ev(O, 'document.visibilityState'),
	})
	const v0 = await vis()
	assert(
		v0.A === 'hidden' && v0.B === 'hidden',
		`precondition: tabs not hidden ${JSON.stringify(v0)}`,
	)

	const stable = async () => {
		const sa = await l3(chrome, A, `state(${q(ROLE)})`)
		const sb = await l3(chrome, B, `state(${q(ROLE)})`)
		const truth = truthOf(await lockTable(chrome, O, ns), ns, ROLE)
		const problems = []
		for (const [who, s] of [
			['A', sa],
			['B', sb],
		]) {
			if (s.hidden !== 'hidden') problems.push(`${who} visibility ${s.hidden}`)
			const ids = (s.members ?? []).map((m) => m.epochId).sort()
			if (ids.join() !== [epochA, epochB].sort().join())
				problems.push(`${who} members ${ids.join('+')}`)
			if (s.leaderOwner?.kind !== 'owned' || s.leaderOwner.epochId !== epochA)
				problems.push(`${who} leader ${JSON.stringify(s.leaderOwner)}`)
			const ro = s.roleOwners[ROLE]
			if (ro?.kind !== 'owned' || ro.epochId !== epochA)
				problems.push(`${who} role ${JSON.stringify(ro)}`)
		}
		if (truth.members.sort().join() !== [epochA, epochB].sort().join())
			problems.push(`lock members ${truth.members}`)
		if (truth.leader?.epoch !== epochA) problems.push(`lock leader ${truth.leader?.epoch}`)
		if (truth.role?.epoch !== epochA) problems.push(`lock role ${truth.role?.epoch}`)
		return { problems, sa, sb }
	}
	const first = await until(
		async () => (await stable()).problems.length === 0 && (await stable()),
		8000,
		'initial convergence',
	)
	const changeKinds = ['leader-change', 'role-change', 'members']
	const baseline = {
		A: first.sa.log.filter((e) => changeKinds.includes(e.k)).length,
		B: first.sb.log.filter((e) => changeKinds.includes(e.k)).length,
	}
	const tInfo0 = { A: await l3(chrome, A, 'tickInfo()'), B: await l3(chrome, B, 'tickInfo()') }
	const t0 = Date.now()
	let samples = 0
	let last = first
	while (Date.now() - t0 < HOLD_MS) {
		await sleep(SAMPLE_MS)
		const cur = await stable()
		samples += 1
		assert(
			cur.problems.length === 0,
			`after ${fmt(Date.now() - t0)} (sample ${samples}): ${cur.problems.join('; ')}`,
		)
		last = cur
	}
	const held = Date.now() - t0
	assert(held >= 8 * 60 * 1000, `only ${fmt(held)} passed`)
	// Nothing changed owner or membership during the hold.
	for (const [who, s] of [
		['A', last.sa],
		['B', last.sb],
	]) {
		const n = s.log.filter((e) => changeKinds.includes(e.k)).length
		assert(n === baseline[who], `${who} saw ${n - baseline[who]} change events during the hold`)
	}
	// Precondition 2: Chrome throttled the hidden pages' timers. A 50 ms interval runs 20/s unthrottled.
	const tInfo1 = { A: await l3(chrome, A, 'tickInfo()'), B: await l3(chrome, B, 'tickInfo()') }
	const rate = (a, b) => ((b.count - a.count) / (b.now - a.now)) * 1000
	const rateA = rate(tInfo0.A, tInfo1.A)
	const rateB = rate(tInfo0.B, tInfo1.B)
	assert(
		rateA < 4 && rateB < 4,
		`precondition: timers were not throttled in the hidden pages (50 ms interval ran ${rateA.toFixed(2)}/s and ${rateB.toFixed(2)}/s over ${fmt(held)}; unthrottled is 20/s)`,
	)
	// The 1 s interval spacing, early (first 4.5 min) and late.
	const stamps = tInfo1.A.ticks1s.filter((t) => t >= t0)
	const early = spacing(stamps.filter((t) => t < t0 + 270000))
	const late = spacing(stamps.filter((t) => t >= t0 + 330000))
	const f = (s) =>
		s
			? `n=${s.n} min=${Math.round(s.min)} mean=${Math.round(s.mean)} max=${Math.round(s.max)}ms`
			: 'none'
	return [
		'hidden via Target.activateTarget on a third tab (visibilityState read in-page)',
		`visibility A=${last.sa.hidden} B=${last.sb.hidden}`,
		`held ${fmt(held)}, ${samples} samples every ${SAMPLE_MS / 1000}s`,
		`50ms-interval rate A=${rateA.toFixed(2)}/s B=${rateB.toFixed(2)}/s (unthrottled 20/s)`,
		`1s-interval gaps first 4.5min ${f(early)}; after 5.5min ${f(late)}`,
		'leader=A, members=A+B, role owner=A at every sample, 0 change events',
	].join('; ')
}
