// G18: a second open of a role whose window is live. From the opener (which holds the
// WindowProxy) the result is 'focused' and focus() foregrounds the tab; from a tab without
// the WindowProxy it is 'already-open' plus a focus-request delivered to the owner.
import { assert, l3, q, sleep, tabulaPage, until } from './common.mjs'
import { popupTarget } from './popup-gesture.mjs'

export const id = 'focus'
const ROLE = 'editor'

const view = (chrome, page) =>
	chrome
		.ev(page, 'JSON.stringify({ vis: document.visibilityState, focus: document.hasFocus() })')
		.then(JSON.parse)

const settled = (chrome, page, what) =>
	until(
		async () => {
			const s = await l3(chrome, page, 'state()')
			return s.open && s.open !== 'pending' && s.open !== 'idle' && s
		},
		8000,
		what,
	)

export async function run(ctx) {
	const { chrome, base } = ctx
	const ns = 'l3-focus'
	const known = new Set((await chrome.targets()).map((t) => t.targetId))
	const target = `${base}/harness.html?auto=${ROLE}&ns=${ns}`
	const C = await tabulaPage(ctx, ns)
	await l3(chrome, C, `configureOpen(${q(ROLE)}, ${q(target)}, 4000)`)
	await chrome.activate(C)
	await sleep(500)
	await chrome.click(C, 100, 50)
	const s1 = await settled(chrome, C, 'first open')
	assert(s1.open.status === 'opened', `first open: ${JSON.stringify(s1.open)}`)
	const popup = await popupTarget(chrome, ns, known)
	assert(popup, 'no popup target')
	const P = { targetId: popup.targetId }
	await until(
		async () => (await l3(chrome, P, 'state()')).claim?.status === 'claimed',
		5000,
		'popup claim',
	)

	// 'focused': C holds the live WindowProxy. Put C in front so the popup is not.
	await chrome.activate(C)
	await sleep(600)
	const pBefore = await view(chrome, P)
	const cBefore = await view(chrome, C)
	assert(
		pBefore.vis === 'hidden' && pBefore.focus === false,
		`precondition: popup is not in the background (${JSON.stringify(pBefore)})`,
	)
	assert(
		cBefore.vis === 'visible',
		`precondition: opener not in front (${JSON.stringify(cBefore)})`,
	)
	await l3(chrome, C, `configureOpen(${q(ROLE)}, ${q(target)}, 4000)`)
	await chrome.click(C, 100, 50)
	const s2 = await settled(chrome, C, 'second open')
	const call2 = s2.log.filter((e) => e.k === 'open-call').at(-1)
	assert(call2.activation.isActive === true, 'second open was not inside a user activation')
	assert(
		s2.open.status === 'focused',
		`second open from the opener returned ${JSON.stringify(s2.open)}`,
	)
	const pAfter = await until(
		async () => {
			const v = await view(chrome, P)
			return v.vis === 'visible' && v.focus && v
		},
		5000,
		'popup to be foregrounded and focused',
		100,
	).catch(async () => `NOT foregrounded: ${JSON.stringify(await view(chrome, P))}`)
	assert(
		typeof pAfter === 'object',
		`focus not observable in headless: popup after focused result ${pAfter}; before ${JSON.stringify(pBefore)}`,
	)
	const cAfter = await view(chrome, C)
	const pLog = await l3(chrome, P, 'state()')

	// already-open plus focus-request: a tab without the WindowProxy.
	const D = await tabulaPage(ctx, ns)
	await l3(chrome, D, `configureOpen(${q(ROLE)}, ${q(target)}, 4000)`)
	await chrome.activate(D)
	await sleep(500)
	const nReq0 = pLog.log.filter((e) => e.k === 'focus-request').length
	await chrome.click(D, 100, 50)
	const s3 = await settled(chrome, D, 'third open')
	assert(
		s3.open.status === 'already-open',
		`open from a tab without the window returned ${JSON.stringify(s3.open)}`,
	)
	const req = await until(
		async () => {
			const s = await l3(chrome, P, 'state()')
			return s.log.filter((e) => e.k === 'focus-request').length > nReq0 && s
		},
		5000,
		'focus-request at the owner',
	)
	const dView = await view(chrome, D)
	const nReq = req.log.filter((e) => e.k === 'focus-request').length - nReq0
	return `second open from opener: isActive=true at call -> focused; popup before ${JSON.stringify(pBefore)} -> after ${JSON.stringify(pAfter)}; opener after ${JSON.stringify(cAfter)}; open from a tab without the WindowProxy -> already-open, owner received focus-request (${nReq}); that tab after ${JSON.stringify(dView)} (focus-request is a request, not focus)`
}
