import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { baselineProblems } from './api-baseline-policy.mjs'

const sha = (text) => createHash('sha256').update(text).digest('hex')
const dir = 'v1-milestone/api-baselines/9.9.9'
const baseline = {
	dir,
	manifest: { declarations: [{ file: 'dist/index.d.ts', sha256: sha('export {}\n') }] },
}
const files = { [`${dir}/dist/index.d.ts`]: 'export {}\n' }
const read = (relative) => files[relative] ?? null

describe('baselineProblems', () => {
	it('passes a tracked declaration whose hash matches', () => {
		expect(baselineProblems([baseline], { tracked: new Set(Object.keys(files)), read })).toEqual([])
	})

	it('fails a declaration that exists on disk but is not tracked (an ignored file)', () => {
		expect(baselineProblems([baseline], { tracked: new Set(), read })).toEqual([
			`${dir}/dist/index.d.ts: not tracked by git`,
		])
	})

	it('fails a missing declaration', () => {
		expect(
			baselineProblems([baseline], { tracked: new Set(Object.keys(files)), read: () => null }),
		).toEqual([`${dir}/dist/index.d.ts: missing`])
	})

	it('fails a declaration whose hash differs from the manifest', () => {
		const problems = baselineProblems([baseline], {
			tracked: new Set(Object.keys(files)),
			read: () => 'export const x = 1\n',
		})
		expect(problems).toHaveLength(1)
		expect(problems[0]).toMatch(/does not match manifest/)
	})

	it('fails a baseline with no manifest declarations', () => {
		expect(baselineProblems([{ dir, manifest: null }], { tracked: new Set(), read })).toEqual([
			`${dir}/manifest.json: lists no declarations`,
		])
	})
})
