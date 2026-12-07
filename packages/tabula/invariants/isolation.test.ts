import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import type { Peer } from './adapter'
import { invariant } from './invariant'

const source = (file: string) => readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8')

invariant(
	'D4',
	'clearing localStorage does not change who owns the leader or a role, or what peers accept next',
	async (a) => {
		const peers: Peer[] = []
		for (let i = 0; i < 4; i++) {
			const peer = await a.tab()
			peer.joinLeaderElection()
			peers.push(peer)
			await a.advance(500)
		}
		const owner = await peers[1].claim('editor')
		expect(owner.status).toBe('claimed')
		expect(peers[0].isLeader()).toBe(true)
		// First handover: the leader generation moves past 1.
		await peers[0].destroy()
		await a.advance(3000)
		const alive = () => peers.filter((p) => p !== peers[0])
		const second = alive().find((p) => p.isLeader())
		expect(second, 'a second leader took over').toBeDefined()
		const keys = a.storageKeyCount()
		a.clearStorage()
		expect(a.storageKeyCount()).toBe(0)
		void keys
		// Clearing must not move the role or the leader.
		await a.advance(3000)
		expect(second?.isLeader()).toBe(true)
		expect(peers[2].ownerOf('editor') ?? peers[3].ownerOf('editor')).toBe(peers[1].id())
		// Second handover after the clear: every remaining peer must follow the new leader.
		await (second as Peer).destroy()
		await a.advance(3000)
		const rest = alive().filter((p) => p !== second)
		const third = rest.find((p) => p.isLeader())
		expect(third, 'a third leader took over').toBeDefined()
		const views = rest.map((p) => `${p.id().slice(0, 4)}->${p.leaderId()?.slice(0, 4) ?? null}`)
		const disagree = rest.filter((p) => p.leaderId() !== third?.id())
		return disagree.length === 0
			? null
			: `after the clear, new leader is ${third?.id().slice(0, 4)} but peers see ${views.join(', ')}`
	},
	/but peers see/,
)

it('D4: 1.0 core has no storage dependency to clear (structural)', () => {
	const files = ['core.ts', 'runtime.ts', 'memory.ts'].map(source).join('\n')
	expect(files).not.toMatch(/\blocalStorage\b|\bsessionStorage\b/)
})

invariant(
	'D7',
	'a namespace that is a prefix of another never sees, or damages, the other roles',
	async (a) => {
		const inner = await a.tab({ namespace: 'a:view' })
		const claimed = await inner.claim('editor')
		expect(claimed.status).toBe('claimed')
		await a.advance(1000)
		const outer = await a.tab({ namespace: 'a' })
		await a.advance(1000)
		const late = await a.tab({ namespace: 'a:view' })
		await a.advance(1000)
		const foreign = outer.ownerOf('view:editor')
		const lateView = late.ownerOf('editor')
		const problems: string[] = []
		if (foreign !== null) problems.push(`namespace "a" sees role "view:editor" owned by ${foreign}`)
		if (lateView !== inner.id())
			problems.push(
				`a tab of "a:view" that starts later sees "editor" owned by ${lateView}, not ${inner.id()}`,
			)
		return problems.length === 0 ? null : problems.join('; ')
	},
	/namespace "a" sees role|starts later sees "editor" owned by null/,
)

invariant(
	'N4',
	'two namespaces in one document keep independent tab identities',
	async (a) => {
		const [one, two] = await a.idsAcrossNamespaces()
		expect(one).toBeTruthy()
		expect(two).toBeTruthy()
		return one !== two ? null : `namespaces "one" and "two" report the same id ${one}`
	},
	/report the same id/,
)

it('N4: 1.0 core keeps no tab id in page storage (structural)', () => {
	expect(source('core.ts')).not.toMatch(/sessionStorage|tabula:tab-id/)
})

invariant(
	'M5',
	'no protocol-internal event reaches a public listener',
	async (a) => {
		a.popupsClaim('editor')
		const opener = await a.tab()
		const deliveries = a.internalNameDeliveries(opener)
		const tracker = a.open(opener, 'editor')
		await a.advance(3000)
		expect(tracker.outcome().kind, 'the open flow actually ran to completion').toBe('opened')
		expect(opener.ownerOf('editor')).not.toBeNull()
		const got = deliveries()
		return got.length === 0 ? null : `public listeners were given ${JSON.stringify(got)}`
	},
	/public listeners were given \["event:view:intent-claim"\]/,
)

invariant(
	'D5',
	'when two tabs open one role at once and it ends up claimed, neither reports a timeout',
	async (a) => {
		a.popupsClaim('editor')
		const first = await a.tab()
		const second = await a.tab()
		const one = a.open(first, 'editor')
		const two = a.open(second, 'editor')
		await a.advance(15_000)
		const owner = first.ownerOf('editor') ?? second.ownerOf('editor')
		expect(owner, 'the role ended up owned').not.toBeNull()
		const outcomes = [one.outcome(), two.outcome()]
		expect(
			outcomes.some((o) => o.kind === 'pending'),
			'both opens settled',
		).toBe(false)
		const timed = outcomes.filter((o) => o.kind === 'timeout')
		return timed.length === 0
			? null
			: `role owned by ${owner} but ${timed.length} open reported a timeout: ${JSON.stringify(outcomes)}`
	},
	/open reported a timeout/,
)

invariant(
	'D6',
	'a claim made while peers verify that a dead owner is gone succeeds',
	async (a) => {
		const { result, probeObserved } = await a.claimWhileVacancyChecked('editor')
		expect(probeObserved === false, 'peers did run their vacancy check').toBe(false)
		return result.status === 'claimed'
			? null
			: `claim during vacancy verification returned ${JSON.stringify(result)}`
	},
	/claim during vacancy verification returned/,
)
