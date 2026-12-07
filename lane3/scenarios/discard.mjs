// G4: a discarded leader tab. Page.setWebLifecycleState 'discarded' is tried first and its
// result recorded. Headless Chrome rejects it, so the discard is forced through
// chrome://discards (Urgent Discard), the same path S5 A23 used. A tab close is never used.
import {
	assert,
	NotProduced,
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

export const id = 'discard'
const BOUND_MS = 15000
const deep = `const walk = (r, o = []) => { for (const e of r.querySelectorAll('*')) { o.push(e); if (e.shadowRoot) walk(e.shadowRoot, o); } return o; };`

export async function run(ctx) {
	const { chrome, base } = ctx
	const ns = 'l3-discard'
	const marker = `victim-${Date.now()}`

	// 1. The lifecycle route, tried first.
	const probe = await chrome.newPage(`${base}/away.html`)
	ctx.pages.push(probe)
	let lifecycle
	try {
		const sid = await chrome.attach(probe.targetId)
		await chrome.send('Page.setWebLifecycleState', { state: 'discarded' }, sid)
		lifecycle = 'accepted'
	} catch (error) {
		lifecycle = error.message
	}
	await chrome.detach(probe.targetId)
	await chrome.closePage(probe)

	// 2. chrome://discards behind the in-profile toggle.
	const U = {
		targetId: (await chrome.send('Target.createTarget', { url: 'chrome://chrome-urls/' })).targetId,
	}
	await sleep(1500)
	try {
		await chrome.ev(
			U,
			`(() => { ${deep} const b = walk(document).find(e => e.tagName === 'CR-BUTTON' && /Enable internal/.test(e.textContent)); if (!b) return 'none'; b.click(); return 'clicked' })()`,
			{ gesture: true },
		)
	} catch (error) {
		throw new NotProduced(
			`Page.setWebLifecycleState discarded -> ${lifecycle}; chrome://chrome-urls toggle failed: ${error.message}`,
		)
	}
	await sleep(800)
	await chrome.detach(U.targetId)
	await chrome.closePage(U)

	const A = await tabulaPage(ctx, ns, {}, `v=${marker}`)
	await l3(chrome, A, 'runLeader()')
	await until(() => l3(chrome, A, 'state()').then((s) => s.leaderRunning), 5000, 'A leader start')
	const B = await tabulaPage(ctx, ns)
	await l3(chrome, B, 'runLeader()')
	const O = await observerPage(ctx)
	const epochA = (await l3(chrome, A, 'state()')).epochId
	const epochB = (await l3(chrome, B, 'state()')).epochId
	const before = truthOf(await lockTable(chrome, O, ns), ns)
	assert(
		before.leader?.epoch === epochA && before.members.length === 2,
		`setup: leader ${before.leader?.epoch}`,
	)
	const D = {
		targetId: (await chrome.send('Target.createTarget', { url: 'chrome://discards/' })).targetId,
	}
	ctx.pages.push(D)
	await sleep(2500)
	await chrome.activate(D)
	await sleep(300)
	const hiddenA = await chrome.ev(A, 'document.visibilityState')
	assert(hiddenA === 'hidden', `precondition: victim not hidden (${hiddenA})`)
	// DevTools sessions block discard: the victim must have none when the button is pressed.
	await chrome.detach(A.targetId)
	const rows = () =>
		chrome.ev(
			D,
			`(() => { ${deep} const dt = walk(document).find(e => e.tagName === 'DISCARDS-TAB'); if (!dt) return null; return [...dt.shadowRoot.querySelectorAll('tbody tr')].filter(r => r.innerText.includes(${q(marker)})).map(r => r.innerText.replace(/\\s+/g, ' ').slice(0, 200)) })()`,
		)
	const row0 = await until(
		async () => (await rows())?.length && rows(),
		8000,
		'victim row on chrome://discards',
	).catch((e) => {
		throw new NotProduced(
			`Page.setWebLifecycleState discarded -> ${lifecycle}; chrome://discards not usable: ${e.message}`,
		)
	})
	const tClick = Date.now()
	const clicked = await chrome.ev(
		D,
		`(() => { ${deep} const dt = walk(document).find(e => e.tagName === 'DISCARDS-TAB'); const row = [...dt.shadowRoot.querySelectorAll('tbody tr')].find(r => r.innerText.includes(${q(marker)})); const el = [...row.querySelectorAll('[is=action-link]')].find(e => e.textContent.trim() === '[Urgent Discard]'); if (!el) return 'no button'; el.click(); return 'clicked' })()`,
		{ gesture: true },
	)
	if (clicked !== 'clicked')
		throw new NotProduced(
			`Page.setWebLifecycleState discarded -> ${lifecycle}; chrome://discards has no Urgent Discard button (${clicked})`,
		)
	// Precondition: Chrome says the row is discarded.
	const row1 = await until(
		async () => {
			const r = await rows()
			return r?.length && /discarded/i.test(r[0]) && r
		},
		8000,
		'victim row to show discarded',
	).catch(() => null)
	if (!row1)
		throw new NotProduced(
			`Page.setWebLifecycleState discarded -> ${lifecycle}; Urgent Discard clicked but the row never showed discarded (row: ${(await rows())?.[0]})`,
		)
	const settled = await until(
		async () => {
			const truth = truthOf(await lockTable(chrome, O, ns), ns)
			const sb = await l3(chrome, B, 'state()')
			return (
				truth.leader?.epoch === epochB &&
				!truth.members.includes(epochA) &&
				(sb.members ?? []).length === 1 &&
				sb.leaderRunning &&
				sb.leaderOwner?.epochId === epochB
			)
		},
		BOUND_MS,
		'B sees A leave and leads',
		25,
	)
	const took = Date.now() - tClick
	assert(settled && took <= BOUND_MS, `took ${took} ms`)
	const t = await lockTable(chrome, O, ns)
	assert(
		[...t.held, ...t.pending].every((l) => !l.name.includes(epochA)),
		'locks of the discarded epoch remain',
	)
	// The tab is discarded: bring it back and ask the new document.
	const tgt = (await chrome.targets()).find((x) => x.type === 'page' && x.url.includes(marker))
	assert(tgt, 'discarded tab target not listed')
	await chrome.activate({ targetId: tgt.targetId })
	const wd = await until(
		async () => chrome.ev({ targetId: tgt.targetId }, 'document.wasDiscarded'),
		10000,
		'wasDiscarded on reactivation',
		200,
	).catch(() => false)
	assert(wd === true, `precondition: document.wasDiscarded after reactivation is ${wd}`)
	return `FORCED discard via chrome://discards [Urgent Discard] (Page.setWebLifecycleState discarded -> ${lifecycle}); row before "${row0[0].slice(0, 60)}", after "${row1[0].slice(0, 90)}"; reactivated tab reports document.wasDiscarded=true; B saw A leave and became leader ${fmt(took)} after the click (bound ${BOUND_MS} ms); 0 locks left`
}
