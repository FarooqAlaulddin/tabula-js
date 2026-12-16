// The Phase 5 lane 3 suite: one scenario per file under scenarios/. A scenario asserts its
// precondition before its outcome, and either returns a short fact string (PASS), throws
// (FAIL) or throws NotProduced (the real event could not be produced in this environment).
import * as bfcache from './scenarios/bfcache.mjs'
import { NotProduced, sleep } from './scenarios/common.mjs'
import * as crash from './scenarios/crash.mjs'
import * as discard from './scenarios/discard.mjs'
import * as focus from './scenarios/focus.mjs'
import * as freeze from './scenarios/freeze.mjs'
import * as hidden from './scenarios/hidden-8min.mjs'
import * as insecure from './scenarios/insecure-origin.mjs'
import * as popup from './scenarios/popup-gesture.mjs'
import * as t5f from './scenarios/t5f-handover.mjs'

const SCENARIOS = [hidden, freeze, bfcache, discard, crash, popup, focus, t5f, t5f.recipe, insecure]

export async function runSuite({ chrome, base }) {
	const only = process.argv.slice(3)
	let passed = 0
	let failed = 0
	let notProduced = 0
	let ran = 0
	for (const scenario of SCENARIOS) {
		if (only.length && !only.some((f) => scenario.id.includes(f))) continue
		ran += 1
		const known = new Set((await chrome.targets()).map((t) => t.targetId))
		const ctx = { chrome, base, pages: [] }
		const t0 = Date.now()
		try {
			const facts = await scenario.run(ctx)
			passed += 1
			console.log(`PASS ${scenario.id} [${facts}] (${Math.round((Date.now() - t0) / 1000)}s)`)
		} catch (error) {
			const text = String(error?.message ?? error).replace(/\s+/g, ' ')
			if (error instanceof NotProduced) {
				notProduced += 1
				console.log(`NOT-PRODUCED ${scenario.id} ${text}`)
			} else {
				failed += 1
				console.log(`FAIL ${scenario.id} ${text}`)
				if (process.env.LANE3_STACK) console.log(error?.stack)
			}
		} finally {
			for (const page of ctx.pages) await chrome.closePage(page)
			for (const t of await chrome.targets()) {
				if (!known.has(t.targetId) && t.type === 'page')
					await chrome.closePage({ targetId: t.targetId })
			}
			await sleep(500)
		}
	}
	console.log(`SUITE ${passed} passed, ${failed} failed, ${notProduced} not produced of ${ran}`)
	return { passed, failed, notProduced }
}
