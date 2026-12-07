import { describe, expect, it } from 'vitest'
import {
	validateBundle,
	validateGzipSize,
	validateManifest,
	validatePackageOutput,
	validateTarEntries,
} from './package-policy.mjs'

const manifest = {
	name: '@thinkly/tabula-js',
	sideEffects: false,
	engines: { node: '>=20' },
	publishConfig: { access: 'public' },
	exports: {
		'.': {
			import: { types: './dist/index.d.ts', default: './dist/index.js' },
			require: { types: './dist/index.d.cts', default: './dist/index.cjs' },
		},
		'./testing': {
			import: { types: './dist/testing.d.ts', default: './dist/testing.js' },
			require: { types: './dist/testing.d.cts', default: './dist/testing.cjs' },
		},
	},
}

describe('package gate negative controls', () => {
	it('rejects runtime dependencies and broken exports', () => {
		expect(() =>
			validateManifest({ ...manifest, dependencies: { leftpad: '1.0.0' } }, manifest.name),
		).toThrow('runtime dependencies')
		expect(() => validateManifest({ ...manifest, exports: {} }, manifest.name)).toThrow(
			'exports differ',
		)
	})

	it('rejects unexpected tarball files', () => {
		expect(() =>
			validateTarEntries(
				['package/package.json', 'package/dist/core.js', 'package/src.ts'],
				['package/package.json', 'package/dist/core.js', 'package/dist/core.js.map'],
			),
		).toThrow('unexpected=[package/src.ts] missing=[package/dist/core.js.map]')
	})

	it('rejects testing code in the core bundle and gzip overruns', () => {
		expect(() => validateBundle("const profile = 'chrome-158'")).toThrow('testing code leaked')
		expect(() => validateBundle('const ok = true')).not.toThrow()
		expect(() => validateGzipSize(101, 100)).toThrow('budget is 100')
	})
})

describe('validatePackageOutput', () => {
	const paths = { root: '/repo', tmp: '/tmp' }

	it('accepts the release folder and the API snapshot temporary folder', () => {
		expect(validatePackageOutput('/repo/release-artifacts/p-1.0.tgz', paths)).toBe(
			'/repo/release-artifacts/p-1.0.tgz',
		)
		expect(validatePackageOutput('/tmp/tabula-api-baseline-x1/p-1.0.tgz', paths)).toBe(
			'/tmp/tabula-api-baseline-x1/p-1.0.tgz',
		)
	})

	it.each([
		'/repo/p-1.0.tgz',
		'/repo/release-artifacts/sub/p-1.0.tgz',
		'/repo/release-artifacts/p-1.0.zip',
		'/tmp/p-1.0.tgz',
		'/tmp/other-x1/p-1.0.tgz',
		'/tmp/a/tabula-api-baseline-x1/p-1.0.tgz',
		'/repo/release-artifacts/../p-1.0.tgz',
	])('refuses %s', (output) => {
		expect(() => validatePackageOutput(output, paths)).toThrow(
			/invalid validated-package output path/,
		)
	})
})
