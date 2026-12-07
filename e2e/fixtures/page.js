// Shared fixture code: boots one Tabula instance and exposes what the specs observe.
import { createTabula } from '@thinkly/tabula-js'

export { createTabula }

export function params() {
	return new URLSearchParams(location.search)
}

/**
 * Creates the instance for `namespace` and wires the observers the specs read:
 * window.__tabula, __events, __leaderLifecycle, __ticks, __handles and friends.
 * With `leader`, it also registers the leader task (the 'tick' broadcaster).
 */
export function boot(namespace, { freeze, leader = true } = {}) {
	const tabs = createTabula({ namespace, ...(freeze ? { freeze } : {}) })
	window.__tabula = tabs
	window.__events = []
	window.__ticks = []
	window.__tickSeq = 0
	window.__handles = {}
	window.__handleEnds = {}
	window.__focusRequests = {}
	window.__leaderLifecycle = { setupCount: 0, cleanupCount: 0, reasons: [], claimIds: [] }

	tabs.on('status', (status) => window.__events.push({ type: 'status', status }))
	tabs.on('restored', () => window.__events.push({ type: 'restored' }))
	tabs.members.on('change', (members) =>
		window.__events.push({
			type: 'members',
			count: members === null ? null : members.length,
		}),
	)
	tabs.leader.on('change', (owner) => window.__events.push({ type: 'leader', owner }))
	tabs.roles.on('change', (change) => window.__events.push({ type: 'role', ...change }))
	tabs.channel.on('tick', ({ n }, { from }) => {
		window.__ticks.push({ n, from })
		const badge = document.getElementById('tick-badge')
		if (badge) badge.dataset.count = String(window.__ticks.length)
	})

	if (leader) {
		const audit = new BroadcastChannel(`tabula-e2e-leader-audit:${namespace}`)
		tabs.leader.run(
			(signal, lease) =>
				new Promise((resolve) => {
					const life = window.__leaderLifecycle
					life.setupCount++
					life.claimIds.push(lease.claimId)
					const auditId = `${tabs.epochId()}:${life.setupCount}`
					audit.postMessage({ type: 'start', auditId })
					const timer = setInterval(() => {
						tabs.channel.send('tick', { n: ++window.__tickSeq })
					}, 200)
					signal.addEventListener(
						'abort',
						() => {
							clearInterval(timer)
							life.cleanupCount++
							life.reasons.push(String(signal.reason))
							audit.postMessage({ type: 'end', auditId })
							resolve()
						},
						{ once: true },
					)
				}),
		)
	}

	// Claims a role and records its handle, its end reason and the focus requests it hears.
	window.__claim = async (role) => {
		const result = await tabs.roles.claim(role)
		if (result.status === 'claimed') {
			const { handle } = result
			window.__handles[role] = handle
			window.__focusRequests[role] = 0
			handle.on('focus-request', () => window.__focusRequests[role]++)
			handle.signal.addEventListener('abort', () => (window.__handleEnds[role] = handle.reason), {
				once: true,
			})
			return { status: 'claimed', claimId: handle.claimId }
		}
		if (result.status === 'held') return { status: 'held', owner: result.owner }
		return { status: result.status }
	}
	return tabs
}

export function markReady(tabs) {
	tabs.ready
		.then(() => {
			document.getElementById('status').textContent = 'ready'
		})
		.catch((error) => {
			window.__readyError = { name: error.name, code: error.code }
			document.getElementById('status').textContent = 'failed'
		})
}
