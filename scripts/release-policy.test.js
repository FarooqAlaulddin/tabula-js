import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
	assertDistTag,
	classifyPublishedState,
	decidePublishAction,
	requiredDistTag,
	validateReleaseManifest,
} from './release-policy.mjs'

describe('release dist-tag policy', () => {
	it.each(['0.2.0-alpha.0', '0.2.0', '0.8.0', '0.9.7', '1.0.0-rc.1'])(
		'rejects latest for %s',
		(version) => {
			expect(() => assertDistTag(version, 'latest')).toThrow(/must publish with the next/)
		},
	)

	it('allows latest only for a stable 1.x release', () => {
		expect(requiredDistTag('1.0.0')).toBe('latest')
		expect(() => assertDistTag('1.0.0', 'latest')).not.toThrow()
	})

	it('requires public access and provenance in the manifest', () => {
		const manifest = {
			schemaVersion: 1,
			package: { name: '@thinkly/tabula-js', version: '0.2.0' },
			distTag: 'next',
			access: 'public',
			provenance: false,
		}
		expect(() =>
			validateReleaseManifest(manifest, {
				name: manifest.package.name,
				version: manifest.package.version,
				distTag: 'next',
			}),
		).toThrow(/provenance/)
	})
})

describe('trusted-publishing workflow', () => {
	it('does not configure token-based registry authentication in the publish job', () => {
		const workflow = readFileSync('.github/workflows/release.yml', 'utf8')
		const publishJob = workflow.split('\n  publish:')[1]?.split('\n  verify-published:')[0]

		expect(publishJob).toBeDefined()
		expect(publishJob).toContain('id-token: write')
		expect(publishJob).toContain('release.mjs publish')
		expect(publishJob).toContain('"$RELEASE_VERSION" == 0.*')
		expect(publishJob).not.toContain('registry-url:')
		expect(publishJob).not.toContain('NODE_AUTH_TOKEN:')
		expect(publishJob).not.toContain('NPM_TOKEN:')
	})

	it('passes the exact version as the verifier script argument', () => {
		const workflow = readFileSync('.github/workflows/release.yml', 'utf8')
		const verificationJob = workflow.split('\n  verify-published:')[1]

		expect(verificationJob).toContain(
			'pnpm published:check "${{ needs.candidate.outputs.version }}"',
		)
		expect(verificationJob).not.toContain('pnpm published:check --')
	})
})

describe('publish dry-run decision', () => {
	const id = { name: '@thinkly/tabula-js', version: '0.5.0' }
	const hit = { ...id, status: 0, stdout: '0.5.0\n', stderr: '' }
	const e404 = { ...id, status: 1, stdout: '', stderr: 'npm error code E404' }

	it('classifies a version hit as published and E404 as unpublished', () => {
		expect(classifyPublishedState(hit)).toBe('published')
		expect(classifyPublishedState(e404)).toBe('unpublished')
	})

	it('never treats a non-E404 npm view failure as either state', () => {
		for (const failure of [
			{ ...id, status: 1, stdout: '', stderr: 'npm error code ENOTFOUND' },
			{ ...id, status: 1, stdout: '', stderr: 'npm error code E503' },
			{ ...id, status: 0, stdout: '', stderr: '' },
			{ ...id, status: 0, stdout: '0.4.0\n', stderr: '' },
		]) {
			expect(() => classifyPublishedState(failure)).toThrow(/cannot determine/)
		}
	})

	it('skips only the publish dry-run when the version is already published', () => {
		const decision = decidePublishAction({ mode: 'dry-run', ...id, published: 'published' })
		expect(decision.action).toBe('skip')
		expect(decision.reason).toMatch(/already published/)
	})

	it('runs the publish dry-run when the version is unpublished', () => {
		expect(decidePublishAction({ mode: 'dry-run', ...id, published: 'unpublished' }).action).toBe(
			'run',
		)
	})

	it('fails a real publish of an already-published version', () => {
		expect(() => decidePublishAction({ mode: 'publish', ...id, published: 'published' })).toThrow(
			/already published/,
		)
		expect(decidePublishAction({ mode: 'publish', ...id, published: 'unpublished' }).action).toBe(
			'run',
		)
	})

	it('rejects an unknown state or mode', () => {
		expect(() => decidePublishAction({ mode: 'dry-run', ...id, published: 'unknown' })).toThrow()
		expect(() => decidePublishAction({ mode: 'x', ...id, published: 'published' })).toThrow()
	})

	it('keeps verification outside the skip decision in release.mjs', () => {
		const script = readFileSync('scripts/release.mjs', 'utf8')
		const dryRun = script.split("command === 'dry-run'")[1]?.split("command === 'publish'")[0]
		expect(dryRun?.indexOf('loadAndVerify')).toBeLessThan(dryRun?.indexOf('decidePublishAction'))
	})
})
