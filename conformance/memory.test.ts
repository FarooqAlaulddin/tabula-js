import { describe, test } from 'vitest'
import { World, createTabula } from '../packages/tabula/src/testing'
import { bootFromSearch, createAgent } from './harness/agent'
import { type Driver, type Tab, scenarios } from './scenarios'

/** Drives scenarios over the memory runtime: virtual time advances while a call is pending. */
function memoryDriver(world: World): Driver {
	const pump = async <T>(work: () => Promise<T> | T): Promise<T> => {
		let done = false
		let failure: unknown
		let failed = false
		let value!: T
		const run = Promise.resolve()
			.then(work)
			.then(
				(v) => {
					value = v
				},
				(e) => {
					failed = true
					failure = e
				},
			)
			.then(() => {
				done = true
			})
		for (let i = 0; !done && i < 600; i++) await world.advance(10)
		if (!done) throw new Error('memory driver: call did not settle in 6 s of virtual time')
		await run
		if (failed) throw failure
		return value
	}
	// A window opened by roles.open is a document that boots itself from its URL, as in a browser.
	world.onOpen = (url) => {
		const doc = world.document({ url })
		bootFromSearch(
			createAgent((o) => createTabula(o, doc)),
			new URL(url).search,
		)
		return doc
	}
	return {
		engine: 'memory',
		baseUrl: 'https://app.test/',
		async open(options) {
			const doc = world.document({
				url: 'https://app.test/',
				locks: options?.locks === false ? false : undefined,
				query: options?.query === false ? false : undefined,
			})
			const agent = createAgent((o) => createTabula(o, doc))
			// window.open needs a user gesture in a browser; Playwright's evaluate carries one.
			const proxy = new Proxy({} as Record<string, unknown>, {
				get:
					(_, op: string) =>
					(...args: unknown[]) =>
						pump(() =>
							op === 'open'
								? doc.gesture(() => (agent as any)[op](...args))
								: (agent as any)[op](...args),
						),
			}) as Tab['agent']
			const tab: Tab = {
				agent: proxy,
				locks: () => pump(() => world.query(doc)) as Promise<any>,
				close: () => pump(() => doc.close()),
			}
			return tab
		},
		async until(what, cond) {
			for (let i = 0; i < 400; i++) {
				if (await cond()) return
				await world.advance(25)
			}
			throw new Error(`memory driver: timed out waiting for ${what}`)
		},
	}
}

describe('conformance on the memory runtime', () => {
	for (const scenario of scenarios)
		(scenario.knownIssue ? test.fails : test)(
			`${scenario.guarantees.join(',')}: ${scenario.name}`,
			async () => {
				const world = new World({ seed: 7 })
				await scenario.run(memoryDriver(world))
				if (world.errors.length) throw new Error(`reportError: ${String(world.errors[0])}`)
			},
		)
})
