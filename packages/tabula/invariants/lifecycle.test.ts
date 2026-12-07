import { expect } from 'vitest'
import { invariant } from './invariant'

invariant(
	'D2',
	'destroy while a claim waits leaves no lock held, and a remount can claim',
	async (a) => {
		const A = await a.tab()
		const pending = A.claimNoWait('editor')
		const destroyed = A.destroy()
		await destroyed
		await a.advance(5000)
		void Promise.resolve(pending).catch(() => {})
		const held = a.heldLocks()
		const B = await a.tab()
		const again = await B.claim('editor')
		return held.length === 0 && again.status === 'claimed'
			? null
			: `after destroy, held locks ${JSON.stringify(held)}; remount claim is ${again.status}`
	},
	/held locks \[".*editor/,
)

invariant(
	'N3',
	'destroy while the platform faults on the way out still releases every lock',
	async (a) => {
		const { faultsInjected } = await a.destroyUnderFault('editor')
		expect(faultsInjected, 'the platform actually faulted during destroy').toBeGreaterThan(0)
		const held = a.heldLocks()
		return held.length === 0 ? null : `after a faulting destroy, held locks ${JSON.stringify(held)}`
	},
	/held locks \[".*editor/,
)

invariant(
	'M3',
	'a second instance for one namespace in one document is refused, not silently merged',
	async (a) => {
		const A = await a.tab()
		const result = await a.duplicateInstance(A)
		expect(result.detail).toBeTruthy()
		return result.threw !== null
			? null
			: `${result.detail}${result.sameId ? ' (the two share one id)' : ''}`
	},
	/second instance created; ids (\S+) and \1/,
)

invariant(
	'N6',
	'a send after destroy is reported to the caller instead of being accepted silently',
	async (a) => {
		const result = await a.sendAfterDestroy()
		return result.threw !== null ? null : result.detail
	},
	/returned message/,
)

invariant(
	'N7',
	'open decides synchronously: the window opens in the same call stack as open()',
	async (a) => {
		const A = await a.tab()
		const timing = await a.openCallTiming(A, 'editor')
		return timing.syncCall
			? null
			: `window.open was not called synchronously (first call after ${timing.afterMicrotasks} microtasks)`
	},
	/not called synchronously \(first call after [1-9]\d* microtasks\)/,
)

invariant(
	'M4',
	'a freshly loaded document owns no role until its app claims one',
	async (a) => {
		const before = await a.tab()
		const claimed = await before.claim('editor')
		expect(claimed.status).toBe('claimed')
		expect(before.ownerOf('editor')).toBe(before.id())
		const after = await before.reload()
		expect(after.id()).toBeTruthy()
		await a.advance(3000)
		const owner = after.ownerOf('editor')
		return owner === after.id()
			? `the reloaded document ${after.id()} owns "editor" without any claim() call`
			: null
	},
	/owns "editor" without any claim/,
)
