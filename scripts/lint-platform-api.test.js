import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const script = path.resolve(__dirname, 'lint-platform-api.mjs')
let dir

function lint(files) {
	dir = mkdtempSync(path.join(tmpdir(), 'tabula-lint-'))
	for (const [name, text] of Object.entries(files)) writeFileSync(path.join(dir, name), text)
	return spawnSync(process.execPath, [script, dir], { encoding: 'utf8' })
}

afterEach(() => {
	if (dir) rmSync(dir, { recursive: true, force: true })
	dir = undefined
})

describe('platform API lint', () => {
	it('passes the real sources', () => {
		const result = spawnSync(process.execPath, [script], { encoding: 'utf8' })
		expect(result.stdout).toContain('no violations')
		expect(result.status).toBe(0)
	})

	it('rejects platform globals, wall clocks and randomness in the core', () => {
		const result = lint({
			'core.ts': [
				'export const a = navigator.locks',
				'export const b = Date.now()',
				'export const c = Math.random()',
				'export const d = new BroadcastChannel("x")',
				'export const e = localStorage.getItem("k")',
				'export type W = WindowProxy',
			].join('\n'),
		})
		expect(result.status).toBe(1)
		for (const name of ['navigator', 'Date', 'Math.random', 'BroadcastChannel', 'localStorage'])
			expect(result.stderr).toContain(name)
		expect(result.stderr).not.toContain('WindowProxy')
	})

	it('rejects browser runtime members outside the allowlist', () => {
		const result = lint({
			'runtime.ts': [
				'const g = globalThis as any',
				'export const a = g.navigator.locks',
				'export const b = g.navigator.serviceWorker',
				'export const c = g.indexedDB',
			].join('\n'),
		})
		expect(result.status).toBe(1)
		expect(result.stderr).toContain('g.navigator.serviceWorker')
		expect(result.stderr).toContain('g.indexedDB')
		expect(result.stderr).not.toContain('g.navigator.locks')
	})
})
