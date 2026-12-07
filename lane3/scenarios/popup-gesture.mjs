// G17: roles.open from a real Input.dispatchMouseEvent click opens the popup (inside a real
// user activation); the same call from a timer 6 s or more after the click is blocked by Chrome.
import { assert, fmt, l3, lockTable, q, sleep, tabulaPage, truthOf, until } from './common.mjs'

export const id = 'popup-gesture'
const ROLE = 'editor'

export async function popupTarget(chrome, ns, known) {
	return (await chrome.targets()).find(
		(t) =>
			t.type === 'page' &&
			t.url.includes(`auto=${ROLE}`) &&
			t.url.includes(`ns=${ns}`) &&
			!known.has(t.targetId),
	)
}

export async function run(ctx) {
	const { chrome, base } = ctx
	const ns = 'l3-popup'
	const known = new Set((await chrome.targets()).map((t) => t.targetId))
	const C = await tabulaPage(ctx, ns)
	const target = `${base}/harness.html?auto=${ROLE}&ns=${ns}`
	await l3(chrome, C, `configureOpen(${q(ROLE)}, ${q(target)}, 4000)`)
	await chrome.activate(C)
	await sleep(500)
	const pre = await chrome.ev(
		C,
		'JSON.stringify({ vis: document.visibilityState, active: navigator.userActivation.isActive, been: navigator.userActivation.hasBeenActive })',
	)
	const p0 = JSON.parse(pre)
	assert(
		p0.vis === 'visible' && p0.active === false && p0.been === false,
		`precondition before click: ${pre}`,
	)

	// --- positive: a real mouse click on the button.
	const tClick = Date.now()
	await chrome.click(C, 100, 50)
	const s1 = await until(
		async () => {
			const s = await l3(chrome, C, 'state()')
			return s.open && s.open !== 'pending' && s.open !== 'idle' && s
		},
		8000,
		'open to settle after the click',
	)
	const call = s1.log.find((e) => e.k === 'open-call')
	assert(
		call?.activation.isActive === true,
		`precondition: userActivation.isActive at the open call was ${call?.activation.isActive}`,
	)
	assert(s1.open.status === 'opened', `click open returned ${JSON.stringify(s1.open)}`)
	const popup = await popupTarget(chrome, ns, known)
	assert(popup, 'no popup target after open returned opened')
	const P = { targetId: popup.targetId }
	const sp = await until(
		async () => {
			const s = await l3(chrome, P, `state(${q(ROLE)})`)
			return s.claim?.status === 'claimed' && s
		},
		5000,
		'popup claim',
	)
	assert(
		s1.open.owner.kind === 'owned' && s1.open.owner.epochId === sp.epochId,
		`opener's owner ${JSON.stringify(s1.open.owner)} is not the popup epoch ${sp.epochId}`,
	)
	const truth = truthOf(await lockTable(chrome, C, ns), ns, ROLE)
	assert(
		truth.role?.epoch === sp.epochId,
		`role lock holder ${truth.role?.epoch}, popup ${sp.epochId}`,
	)
	const openedMsg = sp.log.filter((e) => e.k === 'post').map((e) => e.message?.k)

	// --- negative control: close the popup, wait out the activation, call from a timer.
	await chrome.closePage(P)
	await until(
		async () => (await l3(chrome, C, `state(${q(ROLE)})`)).roleOwners[ROLE]?.kind === 'vacant',
		8000,
		'role vacant after popup closed',
	)
	await l3(chrome, C, `configureOpen(${q(ROLE)}, ${q(target)}, 4000)`)
	const wait = Math.max(500, 7500 - (Date.now() - tClick))
	await l3(chrome, C, `openAfter(${wait})`)
	const s2 = await until(
		async () => {
			const s = await l3(chrome, C, 'state()')
			return s.open && s.open !== 'pending' && s.open !== 'idle' && s
		},
		wait + 8000,
		'timer open to settle',
	)
	const timerCall = s2.log.filter((e) => e.k === 'open-call').at(-1)
	const gapMs = timerCall.t - tClick
	assert(
		timerCall.activation.isActive === false,
		`precondition: userActivation.isActive at the timer call was true (${gapMs} ms after the click)`,
	)
	assert(gapMs > 6000, `precondition: timer call only ${gapMs} ms after the click`)
	const extra = await popupTarget(chrome, ns, new Set([...known, popup.targetId]))
	assert(
		s2.open.status === 'blocked',
		`timer open returned ${JSON.stringify(s2.open)} (Chrome ${extra ? 'opened a popup' : 'opened nothing'}) with isActive=false ${gapMs} ms after the click`,
	)
	assert(!extra, 'a popup target exists although open returned blocked')
	return `click: isActive=true at call, open=opened in ${fmt(s1.opens[0].ms)}, popup claimed ${ROLE} (epoch ${sp.epochId.slice(0, 6)}, opener owner matches, role lock held by it, popup posted ${JSON.stringify(openedMsg)}); control: timer call ${fmt(gapMs)} after click with isActive=false hasBeenActive=${timerCall.activation.hasBeenActive} -> open=blocked, no popup target; Chrome popup blocker default (no flag)`
}
