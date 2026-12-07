import type { EndReason } from '../src/core'
import { createTabula } from '../src/testing'
import {
	NS,
	type Tab,
	claimed,
	gate,
	holders,
	locksOf,
	mountActive,
	newWorld,
	roleName,
	run,
	tabulaLocks,
} from './helpers'

// Review finding R10: untested cells. A role stolen by another tab, crossed with the
// lifecycle events the leader steal already has (C25 in hardening-lifecycle.test.ts):
// freeze, bfcache round trip, destroy and remount (G11, G12, G13, G15, G16).

const ROLE = 'one'

/** Records how often a handle ended and with what, and every owner read it was shown. */
function endOf(handle: { signal: AbortSignal; reason: EndReason | null }) {
	const ends: unknown[] = []
	handle.signal.addEventListener('abort', () => ends.push(handle.signal.reason))
	return ends
}

async function rig(options: { freeze?: 'keep' | 'release-leader'; profile?: 'chrome-158' } = {}) {
	const w = newWorld({ profile: options.profile })
	const a = await mountActive(w, { freeze: options.freeze ?? 'keep' })
	const b = await mountActive(w)
	const c = await mountActive(w)
	const handle = await claimed(w, a.t, ROLE)
	await w.settle()
	const ends = endOf(handle)
	// precondition: A holds the role and everyone reads A as the owner
	expect(holders(w, roleName(ROLE)).map((h) => h.doc)).toEqual([a.doc])
	expect(a.t.roles.owner(ROLE)).toMatchObject({ kind: 'owned', self: true })
	expect(b.t.roles.owner(ROLE)).toMatchObject({ kind: 'owned', self: false })
	expect(handle.reason).toBeNull()
	// the thief is tab C, which takes the browser lock with a steal request
	const release = gate()
	const steal = () => void w.steal(c.doc, roleName(ROLE), () => release.promise)
	// vacant is never read from a stolen lock: every read of A, B and C, sampled, and every event
	const vacant: string[] = []
	// C is only the thief's page: its own instance never claimed, so its reads are not shown.
	for (const [name, tab] of [
		['A', a],
		['B', b],
	] as const)
		tab.t.roles.on('change', (event) => {
			if (event.owner.kind === 'vacant') vacant.push(`${name} event`)
		})
	const watch = async (ms: number, step = 5) => {
		for (let i = 0; i < ms; i += step) {
			await w.advance(step)
			for (const [name, tab] of [
				['A', a],
				['B', b],
			] as const)
				if (tab.t.roles.owner(ROLE).kind === 'vacant') vacant.push(`${name} read @${w.now}`)
		}
	}
	return { w, a, b, c, handle, ends, steal, release, vacant, watch }
}

function converged(r: Awaited<ReturnType<typeof rig>>, readers: Tab[]) {
	const thief = r.c.t.epochId()
	for (const tab of readers)
		expect(tab.t.roles.owner(ROLE), 'reads the thief as owner').toMatchObject({
			kind: 'owned',
			epochId: thief,
			self: false,
		})
	expect(holders(r.w, roleName(ROLE)).map((h) => h.doc)).toEqual([r.c.doc])
}

/** Everything is torn down: the thief lets go, all tabs destroy, no tabula lock remains. */
async function noLockLeft(r: Awaited<ReturnType<typeof rig>>, extra: Array<Tab['t']> = []) {
	// while the thief holds the role no tab ever read it vacant (the thief lets go only below)
	expect(r.vacant, 'the thief is never shown as vacant').toEqual([])
	r.release.open()
	await r.w.settle()
	await Promise.all([
		r.a.t.destroy(),
		r.b.t.destroy(),
		r.c.t.destroy(),
		...extra.map((t) => t.destroy()),
	])
	await r.w.settle()
	expect(
		tabulaLocks(r.w).map((l) => `${l.name}:${l.held}`),
		'no held or pending lock after teardown',
	).toEqual([])
	expect(r.w.errors).toEqual([])
}

describe('R10 role steal x freeze / bfcache / destroy / remount', () => {
	it('control: stolen while active, the handle ends once with lost and every tab reads the thief', async () => {
		const r = await rig()
		r.steal()
		await r.watch(20_000, 50)
		expect(r.handle.reason).toBe('lost')
		expect(r.ends).toEqual(['lost'])
		expect(r.handle.signal.aborted).toBe(true)
		converged(r, [r.a, r.b])
		expect(locksOf(r.w, r.a.doc).some((l) => l.name === roleName(ROLE))).toBe(false)
		await noLockLeft(r)
		expect(r.ends).toEqual(['lost'])
	})

	for (const policy of ['keep', 'release-leader'] as const)
		it(`stolen while frozen (${policy}): the loss is heard at resume, once, and the thief is never vacant`, async () => {
			const r = await rig({ freeze: policy })
			r.a.doc.freeze()
			expect(r.a.doc.state).toBe('frozen')
			expect(r.a.t.status()).toBe('frozen')
			r.steal()
			await r.watch(20_000, 50)
			// precondition: the browser has moved the lock to the thief; peers already read it
			expect(holders(r.w, roleName(ROLE)).map((h) => h.doc)).toEqual([r.c.doc])
			expect(r.b.t.roles.owner(ROLE)).not.toMatchObject({ kind: 'vacant' })
			r.a.doc.resume()
			await r.watch(20_000, 50)
			expect(r.handle.reason).toBe('lost')
			expect(r.ends).toEqual(['lost'])
			expect(r.a.t.status()).toBe('active')
			converged(r, [r.a, r.b])
			await noLockLeft(r)
			expect(r.ends).toEqual(['lost'])
		})

	it('stolen, then the page enters the bfcache and restores: lost once, no hold of its own, reads the thief', async () => {
		const r = await rig()
		r.steal()
		await r.watch(50)
		expect(r.handle.reason, 'precondition: the loss was heard before the page left').toBe('lost')
		await r.a.doc.enterCache()
		expect(r.a.doc.state).toBe('cached')
		await r.watch(50)
		expect(r.a.doc.restore()).toBe(true)
		await r.watch(20_000, 50)
		expect(r.handle.reason).toBe('lost')
		expect(r.ends).toEqual(['lost'])
		expect(r.a.t.status()).toBe('active')
		converged(r, [r.a, r.b])
		await noLockLeft(r)
	})

	it('cached first, stolen while cached: the handle ends suspended, once, and restore reads the thief', async () => {
		const r = await rig()
		await r.a.doc.enterCache()
		expect(r.a.doc.state).toBe('cached')
		expect(r.handle.reason).toBe('suspended')
		expect(r.ends).toEqual(['suspended'])
		r.steal()
		await r.watch(100)
		expect(holders(r.w, roleName(ROLE)).map((h) => h.doc)).toEqual([r.c.doc])
		expect(r.a.doc.restore()).toBe(true)
		await r.watch(20_000, 50)
		expect(r.handle.reason).toBe('suspended')
		expect(r.ends).toEqual(['suspended'])
		converged(r, [r.a, r.b])
		await noLockLeft(r)
	})

	it('stolen after the loss was heard, then destroyed: the end stays lost and nothing is left behind', async () => {
		const r = await rig()
		r.steal()
		await r.watch(100)
		expect(r.handle.reason, 'precondition: already lost').toBe('lost')
		await r.a.t.destroy()
		expect(r.handle.reason).toBe('lost')
		expect(r.ends).toEqual(['lost'])
		expect(locksOf(r.w, r.a.doc), 'the destroyed tab holds no tabula lock').toEqual([])
		await r.watch(20_000, 50)
		converged(r, [r.b])
		await noLockLeft(r)
	})

	it('destroyed in the same turn as the steal, before the loss is heard: one end, destroyed or lost', async () => {
		const r = await rig()
		r.steal()
		expect(r.handle.reason, 'precondition: the steal has not reached A yet').toBeNull()
		const gone = r.a.t.destroy()
		expect(r.handle.reason).toBe('destroyed')
		await gone
		await r.watch(20_000, 50)
		expect(r.handle.reason).toBe('destroyed')
		expect(r.ends).toEqual(['destroyed'])
		expect(locksOf(r.w, r.a.doc)).toEqual([])
		converged(r, [r.b])
		await noLockLeft(r)
	})

	it('stolen, then destroyed and remounted: the new instance is refused with the thief as owner', async () => {
		const r = await rig()
		r.steal()
		await r.watch(50)
		expect(r.handle.reason).toBe('lost')
		const gone = r.a.t.destroy()
		const next = createTabula({ namespace: NS }, r.a.doc)
		await r.w.settle()
		await gone
		await r.w.settle()
		expect(next.status()).toBe('active')
		const result = await run(r.w, () => next.roles.claim(ROLE))
		expect(result).toMatchObject({
			status: 'held',
			owner: { kind: 'owned', epochId: r.c.t.epochId(), self: false },
		})
		expect(r.ends).toEqual(['lost'])
		converged(r, [r.b])
		expect(next.roles.owner(ROLE)).toMatchObject({ kind: 'owned', epochId: r.c.t.epochId() })
		expect(r.vacant, 'the thief is never shown as vacant').toEqual([])
		// the thief leaves: the remounted instance can claim, and holds exactly once
		r.release.open()
		r.vacant.length = 0
		await r.w.settle()
		const again = await run(r.w, () => next.roles.claim(ROLE))
		expect(again.status).toBe('claimed')
		expect(holders(r.w, roleName(ROLE)).map((h) => h.doc)).toEqual([r.a.doc])
		await noLockLeft(r, [next])
	})

	it('remount before the steal is heard: the old handle ends once, the new instance loses to the thief', async () => {
		const r = await rig()
		const gone = r.a.t.destroy()
		const next = createTabula({ namespace: NS }, r.a.doc)
		expect(r.handle.reason).toBe('destroyed')
		await r.w.settle()
		await gone
		// A let go of the role itself, so a vacant read up to here is right; the steal follows
		await r.w.settle()
		r.vacant.length = 0
		r.steal()
		await r.w.settle()
		expect(next.status()).toBe('active')
		const result = await run(r.w, () => next.roles.claim(ROLE))
		expect(result.status).toBe('held')
		expect(r.ends).toEqual(['destroyed'])
		converged(r, [r.b])
		await noLockLeft(r, [next])
	})
})
