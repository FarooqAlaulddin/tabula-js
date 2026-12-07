// Recipe 1: one server connection through the leader.
//
// One tab per browser holds the server stream (for example an EventSource) and relays
// every event to the other tabs on the channel. Every tab, the leader included, applies
// an event only when its id is above the last id it applied, so a resumed old leader,
// a handover overlap or a cursor catch-up can repeat events without harm.
//
// Uses only the public API. See leader-connection.md for the reasoning.
import type { Tabula } from '@thinkly/tabula-js'

/** One server event. Ids increase along the stream. */
export interface FeedEvent {
	readonly id: number
	readonly data: unknown
}

/** Opens one server connection from `cursor` (null: let the server re-anchor). */
export interface FeedTransport {
	connect(cursor: number | null, onEvent: (event: FeedEvent) => void): () => void
}

/** The channel messages this recipe uses. An app's message map includes these. */
export type FeedMessages = {
	'feed:event': FeedEvent
	'feed:cursor-request': null
	'feed:cursor': { cursor: number }
}

export interface FeedOptions {
	transport: FeedTransport
	/** Called once per event id, in the order events arrive, only when the id is new. */
	apply(event: FeedEvent): void
	/** How long a new leader with no cursor waits for peers' cursors. Default 300 ms. */
	cursorWaitMs?: number
	/** The timer behind cursorWaitMs; tests pass a virtual clock. Default setTimeout. */
	sleep?: (ms: number) => Promise<void>
}

export interface Feed {
	/** 'direct' when the browser lacks a capability: this tab connects on its own. */
	readonly mode: 'shared' | 'direct'
	/** The last applied event id, or null before the first event. */
	cursor(): number | null
	/** Lets another tab take the connection: stop, then queue again behind waiting tabs. */
	yieldLeadership(): Promise<void>
	stop(): Promise<void>
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/**
 * Starts the feed once `tabs` is ready. Create `tabs` with `freeze: 'release-leader'`:
 * a frozen leader would otherwise keep the stream lock while its connection stalls.
 */
export async function startFeed<M extends FeedMessages>(
	app: Tabula<M>,
	options: FeedOptions,
): Promise<Feed> {
	// The recipe's messages are a subset of the app's map; this view types them.
	const tabs = app as unknown as Tabula<FeedMessages>
	const sleep = options.sleep ?? defaultSleep
	const listening = new AbortController()
	let last: number | null = null

	const accept = (event: FeedEvent): boolean => {
		if (last !== null && event.id <= last) return false
		last = event.id
		options.apply(event)
		return true
	}

	const caps = await tabs.ready
	const shared =
		caps.locks === 'supported' && caps.query === 'supported' && caps.channel === 'supported'

	if (!shared) {
		// Degraded: without locks there is no leader, without query no reliable
		// handover, without a channel followers would hear nothing. Each tab connects.
		const close = options.transport.connect(null, accept)
		return {
			mode: 'direct',
			cursor: () => last,
			yieldLeadership: async () => {},
			stop: async () => {
				close()
				listening.abort()
			},
		}
	}

	const signal = listening.signal
	tabs.channel.on('feed:event', (event) => accept(event), { signal })
	tabs.channel.on(
		'feed:cursor-request',
		() => {
			if (last !== null) tabs.channel.send('feed:cursor', { cursor: last })
		},
		{ signal },
	)

	/** A new leader's cursor: its own, or the highest a peer reports within the wait. */
	async function findCursor(): Promise<number | null> {
		if (last !== null) return last
		let best: number | null = null
		const replies = new AbortController()
		tabs.channel.on(
			'feed:cursor',
			({ cursor }) => {
				if (best === null || cursor > best) best = cursor
			},
			{ signal: replies.signal },
		)
		tabs.channel.send('feed:cursor-request', null)
		await sleep(options.cursorWaitMs ?? 300)
		replies.abort()
		return last ?? best
	}

	const task = (taskSignal: AbortSignal) =>
		new Promise<void>((resolve) => {
			let close: (() => void) | null = null
			taskSignal.addEventListener(
				'abort',
				() => {
					// First statement: stop the server stream before anything else runs.
					close?.()
					close = null
					resolve()
				},
				{ once: true },
			)
			void findCursor().then((cursor) => {
				if (taskSignal.aborted) return
				close = options.transport.connect(cursor, (event) => {
					if (taskSignal.aborted) return
					accept(event)
					// Relay every event, repeats included: followers drop them by id.
					tabs.channel.send('feed:event', event)
				})
			})
		})

	let registration = tabs.leader.run(task)
	return {
		mode: 'shared',
		cursor: () => last,
		async yieldLeadership() {
			await registration.stop()
			registration = tabs.leader.run(task)
		},
		async stop() {
			listening.abort()
			await registration.stop()
		},
	}
}
