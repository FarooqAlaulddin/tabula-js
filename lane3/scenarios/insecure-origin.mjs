// G2: on an insecure origin (http://insecure.test, mapped to 127.0.0.1 by a host-resolver
// rule) navigator.locks is missing. The capability is reported unsupported, never faked, and
// nothing throws. Needs its own Chrome because the rule is a launch flag.
import { Chrome } from '../lib.mjs'
import { assert, l3, q, sleep } from './common.mjs'

export const id = 'insecure-origin'

export async function run(ctx) {
	const port = new URL(ctx.base).port
	const chrome = await new Chrome().launch(['--host-resolver-rules=MAP insecure.test 127.0.0.1'])
	try {
		const page = await chrome.newPage(`http://insecure.test:${port}/harness.html`)
		await sleep(300)
		const pre = await chrome.ev(
			page,
			`JSON.stringify({ isSecureContext, locks: 'locks' in navigator, hostname: location.hostname, uuid: typeof crypto.randomUUID, bc: typeof BroadcastChannel })`,
		)
		const p = JSON.parse(pre)
		assert(
			p.isSecureContext === false && p.locks === false && p.hostname === 'insecure.test',
			`precondition: ${pre}`,
		)
		// create: any throw is a core defect; report message and stack.
		const created = await chrome.ev(
			page,
			`(() => { try { return JSON.stringify({ ok: true, r: l3.create({ namespace: 'l3-insecure' }) }) } catch (e) { return JSON.stringify({ ok: false, message: String(e), stack: String(e.stack) }) } })()`,
		)
		const c = JSON.parse(created)
		assert(c.ok, `createTabula threw on an insecure origin: ${c.message} | stack: ${c.stack}`)
		const caps = await chrome.ev(page, 'l3.ready().then(c => JSON.stringify(c))').catch((e) => {
			throw new Error(`ready did not resolve: ${e.message}`)
		})
		const cap = JSON.parse(caps)
		assert(cap.locks === 'unsupported' && cap.query === 'unsupported', `capabilities ${caps}`)
		await l3(chrome, page, `claim(${q('editor')})`)
		const claim = await (async () => {
			for (let i = 0; i < 50; i++) {
				const s = await l3(chrome, page, 'state()')
				if (s.claim && s.claim !== 'pending') return s.claim
				await sleep(50)
			}
			return 'pending'
		})()
		assert(claim?.status === 'unsupported', `claim returned ${JSON.stringify(claim)}`)
		await l3(chrome, page, 'runLeader()')
		let s
		for (let i = 0; i < 50; i++) {
			s = await l3(chrome, page, `state(${q('editor')})`)
			if (s.log.some((e) => e.k === 'leader-done')) break
			await sleep(50)
		}
		const done = s.log.find((e) => e.k === 'leader-done')
		assert(done?.reason === 'unsupported', `leader done ${JSON.stringify(done)}`)
		assert(!s.log.some((e) => e.k === 'leader-start'), 'the leader task ran')
		assert(s.leaderOwner?.kind === 'unknown', `leader.owner ${JSON.stringify(s.leaderOwner)}`)
		assert(
			s.roleOwners.editor?.kind === 'unknown',
			`roles.owner ${JSON.stringify(s.roleOwners.editor)}`,
		)
		assert(s.members === null, `members.list ${JSON.stringify(s.members)}`)
		const sent = await l3(chrome, page, 'sendPing()')
		assert(p.bc !== 'function' || sent === 'sent', `channel.send returned ${sent}`)
		await l3(chrome, page, 'destroy()')
		const end = await l3(chrome, page, 'state()')
		assert(end.pageErrors.length === 0, `page errors: ${end.pageErrors.join(' | ')}`)
		return `isSecureContext=${p.isSecureContext} 'locks' in navigator=${p.locks} hostname=${p.hostname} crypto.randomUUID=${p.uuid}; create did not throw, no page errors; capabilities ${caps}; claim=unsupported; leader done=unsupported, task never ran; owners unknown, members null; send=${sent}; destroy resolved; status ${end.status}`
	} finally {
		await chrome.close()
	}
}
