// Lane 5, the parts a script can run: docs/ADVERSARIAL-CHECKLIST.md on visible Chrome and
// Firefox (each with its own temporary profile; the user's browsers are never touched).
// usage: node lane5/run.mjs [group...]   groups: hidden discard restart private popup
// The rest of lane 5 (real clicks, notifications, about:unloads, an installed app, Safari)
// is done by hand or with computer use against the /l5.html page (`node lane5/serve.mjs`).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Chrome } from '../lane3/lib.mjs'
import { l3, lockTable, q, tabulaPage, truthOf, until } from '../lane3/scenarios/common.mjs'
import { startServers } from '../lane4/safari.mjs'
import { Firefox, sleep } from './firefox.mjs'
import { routes } from './page.mjs'

const ROLE = 'editor'
const results = []
const record = (group, item, state, detail) => {
	results.push({ group, item, state, detail })
	console.log(`${state} ${group} ${item} [${detail}]`)
}
const ownerEpoch = (o) => (o?.kind === 'owned' ? o.epochId : null)
const epochs = (s) => (s.members ?? []).map((m) => m.epochId).sort()
const deep =
	'const walk = (r, o = []) => { for (const e of r.querySelectorAll("*")) { o.push(e); if (e.shadowRoot) walk(e.shadowRoot, o); } return o; };'

async function chromeCtx(srv, options = {}) {
	// Headless by default: a run must not open windows on the user's screen.
	const chrome = await new Chrome().launch(options.args ?? [], { headless: true, ...options })
	return { chrome, base: srv.base, pages: [] }
}

// --- 2: hidden 8 minutes in a visible browser --------------------------------------------
const HOLD = 8 * 60 * 1000 + 5000

async function hiddenChrome(srv) {
	const ctx = await chromeCtx(srv)
	const { chrome } = ctx
	try {
		const ns = 'l5-hidden'
		const A = await tabulaPage(ctx, ns)
		await l3(chrome, A, 'runLeader()')
		await l3(chrome, A, `claim(${q(ROLE)})`)
		await until(
			async () => (await l3(chrome, A, 'state()')).claim?.status === 'claimed',
			5000,
			'A claim',
		)
		const B = await tabulaPage(ctx, ns)
		await l3(chrome, B, 'runLeader()')
		const C = await tabulaPage(ctx, ns)
		await chrome.activate(C, [A, B])
		return await hold('Chrome', chrome.version, {
			now: () => chrome.ev(C, 'Date.now()'),
			front: () => l3(chrome, C, `state(${q(ROLE)})`),
			A: () => l3(chrome, A, 'state()'),
			B: () => l3(chrome, B, 'state()'),
		})
	} finally {
		await chrome.close()
	}
}

async function hiddenFirefox(srv) {
	const ff = await new Firefox().launch()
	try {
		const ns = 'l5-hidden'
		const tab = async () => {
			const c = await ff.newTab(`${srv.base}/harness.html`)
			await ff.ev(c, `l3.create(${q({ namespace: ns })})`)
			await ff.ev(c, 'l3.ready()')
			return c
		}
		const A = await tab()
		await ff.ev(A, 'l3.runLeader()')
		await ff.ev(A, `l3.claim(${q(ROLE)})`)
		await until(
			async () => (await ff.ev(A, 'l3.state()')).claim?.status === 'claimed',
			5000,
			'A claim',
		)
		const B = await tab()
		await ff.ev(B, 'l3.runLeader()')
		const C = await tab()
		await ff.activate(C)
		await until(
			async () =>
				(await ff.ev(A, 'document.visibilityState')) === 'hidden' &&
				(await ff.ev(B, 'document.visibilityState')) === 'hidden',
			5000,
			'A and B hidden',
		)
		return await hold('Firefox', ff.version, {
			now: () => ff.ev(C, 'Date.now()'),
			front: () => ff.ev(C, `l3.state(${q(ROLE)})`),
			A: () => ff.ev(A, 'l3.state()'),
			B: () => ff.ev(B, 'l3.state()'),
		})
	} finally {
		await ff.shutdown()
	}
}

/** Samples the front tab every 30 s for 8 minutes; A (leader, role owner) and B stay hidden. */
async function hold(browser, version, read) {
	const s0 = await read.front()
	const eA = (await read.A()).epochId
	const eB = (await read.B()).epochId
	await until(async () => epochs(await read.front()).length === 3, 5000, 'three members')
	const t0 = await read.now()
	const problems = []
	let samples = 0
	while ((await read.now()) - t0 < HOLD) {
		await sleep(30000)
		const s = await read.front()
		samples += 1
		const ids = epochs(s)
		if (!ids.includes(eA) || !ids.includes(eB))
			problems.push(`sample ${samples}: members ${ids.length}`)
		if (ownerEpoch(s.leaderOwner) !== eA) problems.push(`sample ${samples}: leader not A`)
		if (ownerEpoch(s.roleOwners[ROLE]) !== eA) problems.push(`sample ${samples}: role not A`)
	}
	const front = await read.front()
	const changes = front.log.filter((e) => e.t >= t0 && e.k === 'leader-change').length
	const hiddenThrough = (s) => {
		const vis = s.log.filter((e) => e.k === 'visibility')
		return vis.filter((e) => e.t <= t0).at(-1)?.v === 'hidden' && !vis.some((e) => e.t > t0)
	}
	const sA = await read.A()
	const sB = await read.B()
	const ok = problems.length === 0 && changes === 0 && hiddenThrough(sA) && hiddenThrough(sB)
	record(
		'hidden',
		`${browser} ${version} hidden 8 min`,
		ok ? 'PASS' : 'FAIL',
		`${samples} samples every 30s from the front tab (front ${s0.hidden}); A and B hidden throughout ${hiddenThrough(sA)}/${hiddenThrough(sB)}; leader changes ${changes}; ${problems.slice(0, 3).join('; ') || 'members, leader and role owner stable'}`,
	)
}

// --- 3, 4: Chrome discards a follower, a role owner and the leader -------------------------
async function discard(srv) {
	const ctx = await chromeCtx(srv)
	const { chrome } = ctx
	try {
		const ns = 'l5-discard'
		const stamp = Date.now()
		const A = await tabulaPage(ctx, ns, {}, `v=leader-${stamp}`)
		await l3(chrome, A, 'runLeader()')
		await until(async () => (await l3(chrome, A, 'state()')).leaderRunning, 5000, 'A leads')
		const R = await tabulaPage(ctx, ns, {}, `v=owner-${stamp}`)
		await l3(chrome, R, 'runLeader()')
		await l3(chrome, R, `claim(${q(ROLE)})`)
		await until(
			async () => (await l3(chrome, R, 'state()')).claim?.status === 'claimed',
			5000,
			'R claim',
		)
		const F = await tabulaPage(ctx, ns, {}, `v=follower-${stamp}`)
		await l3(chrome, F, 'runLeader()')
		const W = await tabulaPage(ctx, ns)
		await l3(chrome, W, 'runLeader()')
		const epoch = {}
		for (const [k, p] of Object.entries({ A, R, F, W }))
			epoch[k] = (await l3(chrome, p, 'state()')).epochId
		await until(
			async () => epochs(await l3(chrome, W, 'state()')).length === 4,
			5000,
			'four members',
		)

		// chrome://discards sits behind the internal-pages toggle on chrome://chrome-urls.
		const U = {
			targetId: (await chrome.send('Target.createTarget', { url: 'chrome://chrome-urls/' }))
				.targetId,
		}
		await sleep(1500)
		await chrome.ev(
			U,
			`(() => { ${deep} const b = walk(document).find(e => e.tagName === 'CR-BUTTON' && /Enable internal/.test(e.textContent)); if (b) b.click(); return true })()`,
			{ gesture: true },
		)
		await sleep(800)
		await chrome.detach(U.targetId)
		await chrome.closePage(U)
		const D = {
			targetId: (await chrome.send('Target.createTarget', { url: 'chrome://discards/' })).targetId,
		}
		await sleep(2500)
		await chrome.activate(D, [A, R, F, W])

		const row = (marker) =>
			chrome.ev(
				D,
				`(() => { ${deep} const dt = walk(document).find(e => e.tagName === 'DISCARDS-TAB'); if (!dt) return null; const r = [...dt.shadowRoot.querySelectorAll('tbody tr')].find(r => r.innerText.includes(${q(marker)})); return r ? r.innerText.replace(/\\s+/g, ' ').slice(0, 160) : null })()`,
			)
		const discardTab = async (page, marker) => {
			await chrome.detach(page.targetId) // a DevTools session blocks discard
			await until(() => row(marker), 8000, `row ${marker}`)
			const t0 = Date.now()
			const clicked = await chrome.ev(
				D,
				`(() => { ${deep} const dt = walk(document).find(e => e.tagName === 'DISCARDS-TAB'); const r = [...dt.shadowRoot.querySelectorAll('tbody tr')].find(r => r.innerText.includes(${q(marker)})); const el = r && [...r.querySelectorAll('[is=action-link]')].find(e => e.textContent.trim() === '[Urgent Discard]'); if (!el) return 'no button'; el.click(); return 'clicked' })()`,
				{ gesture: true },
			)
			if (clicked !== 'clicked') throw new Error(`discard ${marker}: ${clicked}`)
			await until(
				async () => /discarded/i.test((await row(marker)) ?? ''),
				8000,
				`${marker} discarded`,
			)
			return t0
		}
		let maxHolders = 0
		const watch = async () => {
			const t = await lockTable(chrome, W, ns)
			for (const name of [`tabula-js:v1:${ns}:leader`, `tabula-js:v1:${ns}:view:${ROLE}`])
				maxHolders = Math.max(maxHolders, t.held.filter((l) => l.name === name).length)
			return t
		}

		// Follower.
		{
			const t0 = await discardTab(F, `follower-${stamp}`)
			await until(
				async () => {
					await watch()
					return !epochs(await l3(chrome, W, 'state()')).includes(epoch.F)
				},
				15000,
				'peers drop F',
				25,
			)
			const ms = Date.now() - t0
			const t = await watch()
			const left = [...t.held, ...t.pending].some((l) => l.name.includes(epoch.F))
			record(
				'discard',
				'Chrome follower discarded',
				!left ? 'PASS' : 'FAIL',
				`peers dropped it ${ms}ms after Urgent Discard; locks of its epoch left: ${left}`,
			)
		}
		// Role owner: W claims only once the browser released R's lock.
		{
			const t0 = await discardTab(R, `owner-${stamp}`)
			await l3(chrome, W, `claim(${q(ROLE)})`)
			const s = await until(
				async () => {
					await watch()
					const s = await l3(chrome, W, `state(${q(ROLE)})`)
					return s.claim?.status === 'claimed' && s
				},
				15000,
				'W claims the role',
				25,
			)
			const truth = truthOf(await watch(), ns, ROLE)
			const ok = truth.role?.epoch === epoch.W && ownerEpoch(s.roleOwners[ROLE]) === epoch.W
			record(
				'discard',
				'Chrome role owner discarded',
				ok ? 'PASS' : 'FAIL',
				`W claimed the role ${Date.now() - t0}ms after Urgent Discard; lock table role holder is W: ${truth.role?.epoch === epoch.W}`,
			)
		}
		// Leader.
		{
			const t0 = await discardTab(A, `leader-${stamp}`)
			const s = await until(
				async () => {
					await watch()
					const s = await l3(chrome, W, 'state()')
					return ownerEpoch(s.leaderOwner) === epoch.W && s.leaderRunning && s
				},
				15000,
				'W leads',
				25,
			)
			const truth = truthOf(await watch(), ns)
			const ok = truth.leader?.epoch === epoch.W && epochs(s).join() === epoch.W
			record(
				'discard',
				'Chrome leader discarded',
				ok ? 'PASS' : 'FAIL',
				`W became leader ${Date.now() - t0}ms after Urgent Discard; members left ${epochs(s).length}`,
			)
		}
		record(
			'discard',
			'Chrome never two holders',
			maxHolders <= 1 ? 'PASS' : 'FAIL',
			`max holders of the leader or role lock in any sample: ${maxHolders}`,
		)
		// The discarded follower comes back as a new member.
		{
			const tgt = (await chrome.targets()).find(
				(x) => x.type === 'page' && x.url.includes(`follower-${stamp}`),
			)
			await chrome.activate({ targetId: tgt.targetId })
			const back = { targetId: tgt.targetId }
			const wd = await until(
				async () => chrome.ev(back, 'document.wasDiscarded'),
				10000,
				'reload',
				200,
			)
			await chrome.ev(back, `l3.create(${q({ namespace: ns })})`)
			await chrome.ev(back, 'l3.ready()')
			const eNew = (await l3(chrome, back, 'state()')).epochId
			const seen = await until(
				async () => epochs(await l3(chrome, W, 'state()')).includes(eNew),
				5000,
				'W lists it',
			).catch(() => false)
			record(
				'discard',
				'Chrome reload after discard',
				wd && eNew !== epoch.F && seen ? 'PASS' : 'FAIL',
				`wasDiscarded ${wd}; new epochId ${eNew !== epoch.F}; listed by the peer ${!!seen}`,
			)
		}
	} finally {
		await chrome.close()
	}
}

// --- 6: force-quit and restart -----------------------------------------------------------
async function restartChrome(srv) {
	let ctx = null
	const profile = mkdtempSync(join(tmpdir(), 'lane5-chrome-'))
	const ns = 'l5-restart'
	const url = `${srv.base}/harness.html?auto=${ROLE}&ns=${ns}`
	try {
		// The profile is set to "Continue where you left off", the setting under which Chrome
		// restores tabs after a force-quit.
		mkdirSync(join(profile, 'Default'), { recursive: true })
		writeFileSync(
			join(profile, 'Default', 'Preferences'),
			JSON.stringify({ session: { restore_on_startup: 1 } }),
		)
		ctx = await chromeCtx(srv, { profile })
		const pages = [await ctx.chrome.newPage(url), await ctx.chrome.newPage(url)]
		const before = await until(
			async () => {
				const s = await Promise.all(pages.map((p) => l3(ctx.chrome, p, `state(${q(ROLE)})`)))
				return s.every((x) => x.epochId && ownerEpoch(x.roleOwners[ROLE])) && s
			},
			10000,
			'both pages up, role owned',
		)
		const old = new Set(before.map((s) => s.epochId))
		await sleep(6000) // let Chrome write its session file
		process.kill(-ctx.chrome.proc.pid, 'SIGKILL')
		await sleep(1500)
		ctx = await chromeCtx(srv, { profile, args: ['--restore-last-session'], startPage: null })
		const restored = await until(
			async () => {
				const t = (await ctx.chrome.targets()).filter(
					(x) => x.type === 'page' && x.url.includes(`ns=${ns}`),
				)
				return t.length >= 2 && t
			},
			20000,
			'restored tabs',
		).catch(async (error) => {
			const open = (await ctx.chrome.targets()).filter((x) => x.type === 'page').map((x) => x.url)
			throw new Error(`${error.message}; open pages after relaunch: ${JSON.stringify(open)}`)
		})
		const after = await until(
			async () => {
				const s = await Promise.all(
					restored.map((t) =>
						ctx.chrome.ev(
							{ targetId: t.targetId },
							`typeof l3 === 'object' && l3.state(${q(ROLE)})`,
						),
					),
				)
				return s.every((x) => x?.epochId && ownerEpoch(x.roleOwners[ROLE])) && s
			},
			15000,
			'restored pages up',
		)
		const table = truthOf(
			await lockTable(ctx.chrome, { targetId: restored[0].targetId }, ns),
			ns,
			ROLE,
		)
		const allNew = after.every((s) => !old.has(s.epochId))
		const ownersNew = table.members.every((e) => !old.has(e)) && !old.has(table.role?.epoch)
		record(
			'restart',
			`Chrome ${ctx.chrome.version} force-quit and restore`,
			allNew && ownersNew ? 'PASS' : 'FAIL',
			`${restored.length} tabs restored; new epochIds ${allNew}; lock table members and role holder all new ${ownersNew}`,
		)
	} finally {
		await ctx?.chrome.close()
		rmSync(profile, { recursive: true, force: true })
	}
}

// Firefox restores background tabs only when selected; a restart run loads them all.
const restorePrefs = { 'browser.sessionstore.restore_on_demand': false }

async function restartFirefox(srv) {
	let ff = null
	const profile = mkdtempSync(join(tmpdir(), 'lane5-ff-'))
	const ns = 'l5-restart'
	const url = `${srv.base}/harness.html?auto=${ROLE}&ns=${ns}`
	try {
		ff = await new Firefox().launch({ profile, extraPrefs: restorePrefs })
		const tabs = [await ff.newTab(url), await ff.newTab(url)]
		const before = await until(
			async () => {
				const s = await Promise.all(tabs.map((c) => ff.ev(c, `l3.state(${q(ROLE)})`)))
				return s.every((x) => x.epochId && ownerEpoch(x.roleOwners[ROLE])) && s
			},
			10000,
			'both tabs up, role owned',
		)
		const old = new Set(before.map((s) => s.epochId))
		await sleep(20000) // Firefox writes its session every 15 s
		ff.kill()
		await sleep(1500)
		ff = await new Firefox().launch({ profile, extraPrefs: restorePrefs })
		const restored = await until(
			async () => {
				const t = (await ff.tree()).filter((c) => c.url.includes(`ns=${ns}`))
				return t.length >= 2 && t
			},
			20000,
			'restored tabs',
		).catch(async () => (await ff.tree()).map((c) => c.url))
		if (!Array.isArray(restored) || typeof restored[0] === 'string') {
			record(
				'restart',
				`Firefox ${ff.version} force-quit and restore`,
				'FAIL',
				`tabs not restored; open: ${JSON.stringify(restored)}`,
			)
		} else {
			// A restored background tab may not load until selected.
			for (const c of restored) await ff.activate(c.context)
			const after = await until(
				async () => {
					const s = await Promise.all(
						restored.map((c) => ff.ev(c.context, `typeof l3 === 'object' && l3.state(${q(ROLE)})`)),
					)
					return s.every((x) => x?.epochId && ownerEpoch(x.roleOwners[ROLE])) && s
				},
				15000,
				'restored pages up',
			)
			const allNew = after.every((s) => !old.has(s.epochId))
			const ownerNew = after.every((s) => !old.has(ownerEpoch(s.roleOwners[ROLE])))
			record(
				'restart',
				`Firefox ${ff.version} force-quit and restore`,
				allNew && ownerNew ? 'PASS' : 'FAIL',
				`${restored.length} tabs restored; new epochIds ${allNew}; role owner is a new epoch ${ownerNew}`,
			)
		}
	} finally {
		await ff?.shutdown()
		rmSync(profile, { recursive: true, force: true })
	}
}

// --- 12: Chrome private (off-the-record) window next to a normal window ---------------------
async function privateChrome(srv) {
	const ctx = await chromeCtx(srv)
	const { chrome } = ctx
	try {
		const ns = 'l5-private'
		const N1 = await tabulaPage(ctx, ns)
		const N2 = await tabulaPage(ctx, ns)
		for (const p of [N1, N2]) await l3(chrome, p, 'runLeader()')
		// An off-the-record browser context is what an incognito window runs in.
		const { browserContextId } = await chrome.send('Target.createBrowserContext', {})
		const pPage = async () => {
			const { targetId } = await chrome.send('Target.createTarget', {
				url: `${srv.base}/harness.html`,
				browserContextId,
				newWindow: true,
			})
			const p = { targetId }
			await until(() => chrome.ev(p, "typeof l3 === 'object'"), 10000, 'private page')
			await l3(chrome, p, `create(${q({ namespace: ns })})`)
			await l3(chrome, p, 'ready()')
			await l3(chrome, p, 'runLeader()')
			return p
		}
		const P1 = await pPage()
		const P2 = await pPage()
		const sets = await until(
			async () => {
				const s = await Promise.all([N1, N2, P1, P2].map((p) => l3(chrome, p, 'state()')))
				return s.every((x) => epochs(x).length === 2 && ownerEpoch(x.leaderOwner)) && s
			},
			8000,
			'both sets settle',
		).catch(async () => Promise.all([N1, N2, P1, P2].map((p) => l3(chrome, p, 'state()'))))
		const [n1, n2, p1, p2] = sets
		const nIds = [n1.epochId, n2.epochId].sort().join()
		const pIds = [p1.epochId, p2.epochId].sort().join()
		const ok =
			epochs(n1).join() === nIds &&
			epochs(n2).join() === nIds &&
			epochs(p1).join() === pIds &&
			epochs(p2).join() === pIds &&
			ownerEpoch(n1.leaderOwner) !== ownerEpoch(p1.leaderOwner) &&
			[n1.epochId, n2.epochId].includes(ownerEpoch(n1.leaderOwner)) &&
			[p1.epochId, p2.epochId].includes(ownerEpoch(p1.leaderOwner))
		record(
			'private',
			`Chrome ${chrome.version} off-the-record window`,
			ok ? 'PASS' : 'FAIL',
			`normal tabs list ${epochs(n1).length} members (their own), private tabs ${epochs(p1).length} (their own); each set has its own leader ${ok}`,
		)
	} finally {
		await chrome.close()
	}
}

// --- 7, 8 (item 29): Firefox's popup blocker, outside a click and from a real click --------
async function popupFirefox(srv) {
	const ff = await new Firefox().launch()
	try {
		const ns = 'l5-popup'
		const url = `harness.html?auto=${ROLE}&ns=${ns}`
		const tab = async () => {
			const c = await ff.newTab(`${srv.base}/harness.html`)
			await ff.ev(c, `l3.create(${q({ namespace: ns })})`)
			await ff.ev(c, 'l3.ready()')
			return c
		}
		const A = await tab()
		const B = await tab()
		const result = (c, ms = 15000) =>
			until(
				async () => {
					const o = (await ff.ev(c, 'l3.state()')).open
					return o !== 'pending' && o !== 'idle' && o
				},
				ms,
				'open result',
			)
		const count = async () => (await ff.tree()).length
		const activation = async (c) =>
			JSON.stringify((await ff.ev(c, 'l3.state()')).opens.at(-1)?.activation ?? null)

		// Outside a click: a timer 7 s after the last driver call, so no activation is current.
		await ff.activate(A)
		const n0 = await count()
		await ff.ev(A, `l3.configureOpen('other-role', ${q(url.replace(ROLE, 'other-role'))}, 3000)`)
		await ff.ev(A, 'l3.openAfter(7000)')
		const r0 = await result(A, 20000)
		await sleep(500)
		const extra = (await count()) - n0
		record(
			'popup',
			`Firefox ${ff.version} open outside a click`,
			r0.status === 'blocked' && extra === 0 ? 'PASS' : 'FAIL',
			`timer call, activation at call ${await activation(A)}; result ${r0.status ?? JSON.stringify(r0)}; new windows ${extra}; nothing pending ${(await ff.ev(A, 'l3.state()')).open !== 'pending'}`,
		)

		// From a real click.
		await ff.ev(A, `l3.configureOpen(${q(ROLE)}, ${q(url)}, 10000)`)
		await ff.click(A, '#open')
		const r1 = await result(A)
		const popup = (await ff.tree()).find((c) => c.url.includes(`auto=${ROLE}`))
		record(
			'popup',
			`Firefox ${ff.version} open from a click`,
			r1.status === 'opened' && popup ? 'PASS' : 'FAIL',
			`activation at call ${await activation(A)}; result ${r1.status ?? JSON.stringify(r1)}; popup window ${popup ? 'present' : 'absent'}`,
		)
		if (!popup) return

		// Again from the opener, then from a tab without the WindowProxy.
		await until(
			async () => ownerEpoch((await ff.ev(popup.context, `l3.state(${q(ROLE)})`)).roleOwners[ROLE]),
			5000,
			'popup owns the role',
		)
		await ff.activate(A)
		await ff.ev(A, `l3.configureOpen(${q(ROLE)}, ${q(url)}, 10000)`)
		await ff.click(A, '#open')
		const r2 = await result(A)
		record(
			'popup',
			`Firefox ${ff.version} second open from the opener`,
			r2.status === 'focused' ? 'PASS' : 'FAIL',
			`result ${r2.status ?? JSON.stringify(r2)}`,
		)
		const req0 = (await ff.ev(popup.context, 'l3.state()')).log.filter(
			(e) => e.k === 'focus-request',
		).length
		await ff.activate(B)
		await ff.ev(B, `l3.configureOpen(${q(ROLE)}, ${q(url)}, 10000)`)
		await ff.click(B, '#open')
		const r3 = await result(B)
		const req = await until(
			async () => {
				const n =
					(await ff.ev(popup.context, 'l3.state()')).log.filter((e) => e.k === 'focus-request')
						.length - req0
				return n > 0 && n
			},
			5000,
			'focus-request',
		).catch(() => 0)
		record(
			'popup',
			`Firefox ${ff.version} open from another tab`,
			r3.status === 'already-open' && req > 0 ? 'PASS' : 'FAIL',
			`result ${r3.status ?? JSON.stringify(r3)}; focus-request at the owner ${req}`,
		)
	} finally {
		await ff.shutdown()
	}
}

const groups = {
	// Both run at once; each closes its own browser before the group reports a failure.
	hidden: async (srv) => {
		const failed = (await Promise.allSettled([hiddenChrome(srv), hiddenFirefox(srv)])).filter(
			(r) => r.status === 'rejected',
		)
		if (failed.length) throw new Error(failed.map((r) => r.reason.message).join('; '))
	},
	discard,
	restart: async (srv) => {
		await restartChrome(srv)
		await restartFirefox(srv)
	},
	private: privateChrome,
	popup: popupFirefox,
}
const chosen = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(groups)
const srv = await startServers(routes)
console.log(`server ${srv.base}`)
try {
	for (const name of chosen) {
		const t0 = Date.now()
		try {
			await groups[name](srv)
		} catch (error) {
			record(name, 'group error', 'FAIL', error.message)
		}
		console.log(`  (${name} ${Math.round((Date.now() - t0) / 1000)}s)`)
	}
} finally {
	await srv.close()
}
const failed = results.filter((r) => r.state === 'FAIL').length
console.log(`SUMMARY ${results.filter((r) => r.state === 'PASS').length} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
