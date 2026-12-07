// Helpers shared by the Phase 5 lane 3 scenarios.
import { sleep } from '../lib.mjs'

export { sleep }

/** The scenario could not produce its precondition in this environment (reported, not a pass). */
export class NotProduced extends Error {}

export function assert(condition, message) {
	if (!condition) throw new Error(message)
}

export const l3 = (chrome, page, expr) => chrome.ev(page, `l3.${expr}`)
export const q = (value) => JSON.stringify(value)

export async function until(fn, ms, what, every = 50) {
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

export function names(ns, role = 'editor') {
	return {
		member: `tabula-js:v2:${ns}:t:`,
		leader: `tabula-js:v1:${ns}:leader`,
		role: `tabula-js:v1:${ns}:view:${role}`,
	}
}

/** The browser's own lock table, reduced to one namespace, read from `observer`. */
export async function lockTable(chrome, observer, ns) {
	return chrome.ev(
		observer,
		`navigator.locks.query().then(q => {
			const keep = (l) => l.name.startsWith('tabula-js:') && l.name.includes(${q(`:${ns}:`)})
			const pick = (l) => ({ name: l.name, mode: l.mode, clientId: l.clientId })
			return { held: q.held.filter(keep).map(pick), pending: q.pending.filter(keep).map(pick) }
		})`,
	)
}

/** Who holds what, per the lock table: epoch of each client from its membership lock. */
export function truthOf(table, ns, role = 'editor') {
	const n = names(ns, role)
	const epochOfClient = new Map()
	for (const lock of table.held)
		if (lock.name.startsWith(n.member) && lock.mode === 'exclusive')
			epochOfClient.set(lock.clientId, lock.name.slice(n.member.length))
	const holder = (name) => {
		const lock = table.held.find((l) => l.name === name)
		return lock
			? { clientId: lock.clientId, epoch: epochOfClient.get(lock.clientId) ?? null }
			: null
	}
	return {
		epochOfClient,
		members: [...epochOfClient.values()],
		leader: holder(n.leader),
		role: holder(n.role),
	}
}

/** A harness page with a Tabula instance in `ns`, ready. */
export async function tabulaPage(ctx, ns, options = {}, query = '') {
	const { chrome, base } = ctx
	const page = await chrome.newPage(`${base}/harness.html${query ? `?${query}` : ''}`)
	ctx.pages.push(page)
	// newPage can return on the initial about:blank, before the navigation commits.
	await until(() => chrome.ev(page, "typeof l3 === 'object'"), 10000, 'harness script', 50)
	await l3(chrome, page, `create(${q({ namespace: ns, ...options })})`)
	await l3(chrome, page, 'ready()')
	return page
}

/** A page with no Tabula instance, used only to read the lock table and to hold the foreground. */
export async function observerPage(ctx) {
	const page = await ctx.chrome.newPage(`${ctx.base}/away.html`)
	ctx.pages.push(page)
	return page
}

export async function epochOf(chrome, page) {
	return (await l3(chrome, page, 'state()')).epochId
}

export const fmt = (ms) => `${Math.round(ms)}ms`
