// Lane 2 harness for recipes 1, 3 and 4: the recipe source, unchanged, in a real page,
// against the feed server in conformance/feed-server.ts (same origin).
import {
	type FeedEvent,
	type FeedMessages,
	type FeedTransport,
	startFeed,
} from '../../docs/recipes/leader-connection'
import { type LogoutMessages, logoutEverywhere } from '../../docs/recipes/logout-everywhere'
import { type SkewMessages, watchVersionSkew } from '../../docs/recipes/version-skew'
import { createTabula } from '../../packages/tabula/src/index'

type Messages = FeedMessages & SkewMessages & LogoutMessages

const transport: FeedTransport = {
	connect(cursor, onEvent) {
		const source = new EventSource(`/feed/events?cursor=${cursor ?? ''}`)
		source.onmessage = (message) =>
			onEvent({ id: Number(message.lastEventId), data: message.data } as FeedEvent)
		return () => source.close()
	},
}

const tabs = createTabula<Messages>({ namespace: 'recipes', freeze: 'release-leader' })
const applied: number[] = []
const outdated: string[] = []
let loggedOut = 0
let feed: Awaited<ReturnType<typeof startFeed>> | null = null
let skew: ReturnType<typeof watchVersionSkew> | null = null
let logout: ReturnType<typeof logoutEverywhere> | null = null
;(window as any).__recipes = {
	async startFeed() {
		feed = await startFeed(tabs, { transport, apply: (event) => applied.push(event.id) })
		return feed.mode
	},
	capabilities: () => tabs.capabilities(),
	isLeader: () => {
		const owner = tabs.leader.owner()
		return owner.kind === 'owned' && owner.self
	},
	applied: () => applied,
	yieldLeadership: () => feed?.yieldLeadership(),
	watchSkew() {
		skew = watchVersionSkew(tabs, {
			build: 'v1',
			onOutdated: (version) => outdated.push(version),
			checkServer: () => fetch('/feed/version').then((r) => r.text()),
		})
	},
	report: (version: string) => skew?.report(version),
	outdated: () => outdated,
	watchLogout() {
		logout = logoutEverywhere(tabs, {
			onLoggedOut: () => {
				loggedOut += 1
			},
			checkSession: () => fetch('/feed/session').then((r) => r.text().then((t) => t === 'valid')),
		})
	},
	logout: () => logout?.logout(),
	loggedOut: () => loggedOut,
}
;(window as any).__ready = true
