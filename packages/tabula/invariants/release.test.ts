import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// D9 is a CI property: a release dry-run on an already-published version must not fail the build.
// The model of the CI step: the publish dry-run step is skipped, or npm accepts the version.
// npm publish --dry-run refuses a version that is already on the registry.

type Decision = { action: 'run' | 'skip'; reason?: string }
type Decide = (input: {
	mode: string
	name: string
	version: string
	published: string
}) => Decision

const root = new URL('../../../', import.meta.url)
const NAME = '@thinkly/tabula-js'
const VERSION = '0.5.0'

const dryRunStepPasses = (decide: Decide, published: 'published' | 'unpublished') => {
	const decision = decide({ mode: 'dry-run', name: NAME, version: VERSION, published })
	return decision.action === 'skip' || published === 'unpublished'
}

const policy = async (): Promise<Record<string, any>> => {
	const href = new URL('scripts/release-policy.mjs', root).href
	return import(/* @vite-ignore */ href)
}

/** The dry-run branch of scripts/release.mjs as it was before the D9 fix commit. */
const oldDryRunBranch = () => {
	const source = execFileSync('git', ['show', '9443bc7^:scripts/release.mjs'], {
		cwd: root,
		encoding: 'utf8',
	})
	const start = source.indexOf("command === 'dry-run'")
	const end = source.indexOf("} else if (command === 'publish')")
	expect(start, 'dry-run branch found in the old release.mjs').toBeGreaterThan(-1)
	expect(end).toBeGreaterThan(start)
	return source.slice(start, end)
}

describe('D9: a release dry-run on an already-published version passes CI', () => {
	it('D9: the dry-run step passes on a published version holds on 1.0 (current release policy)', async () => {
		const { decidePublishAction, classifyPublishedState } = await policy()
		expect(
			classifyPublishedState({ name: NAME, version: VERSION, status: 0, stdout: `${VERSION}\n` }),
			'precondition: npm view reports the version as published',
		).toBe('published')
		expect(dryRunStepPasses(decidePublishAction, 'published')).toBe(true)
		// The step is wired to the policy, and artifact verification still runs before it.
		const current = readFileSync(new URL('scripts/release.mjs', root), 'utf8')
		const branch = current.slice(
			current.indexOf("command === 'dry-run'"),
			current.indexOf("} else if (command === 'publish')"),
		)
		expect(branch).toContain('loadAndVerify()')
		expect(branch).toContain('decidePublishAction')
		// A real publish of a published version still fails.
		expect(() =>
			decidePublishAction({
				mode: 'publish',
				name: NAME,
				version: VERSION,
				published: 'published',
			}),
		).toThrow(/already published/)
	})

	it('D9: the dry-run step passes on a published version is violated on 0.5.0 (release.mjs before 9443bc7)', () => {
		const branch = oldDryRunBranch()
		// Reconstruction from git history: the old branch ran npm publish --dry-run unconditionally.
		expect(branch).toContain("'--dry-run'")
		expect(branch).not.toContain('decidePublishAction')
		expect(branch).not.toContain('classifyPublishedState')
		const old: Decide = () => ({ action: 'run', reason: 'unconditional npm publish --dry-run' })
		const passes = dryRunStepPasses(old, 'published')
		console.info(
			`[D9] 0.5.0 observed: old dry-run branch always runs npm publish --dry-run; on ${NAME}@${VERSION} (published) the step passes: ${passes}`,
		)
		expect(passes).toBe(false)
	})
})
