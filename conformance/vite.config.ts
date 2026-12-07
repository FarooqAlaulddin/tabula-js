import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { defineConfig } from 'vite'
import { feedServer } from './feed-server'

export const PORT = 54137

// The published 0.5.0 artifact for the mixed-deployment test (G22), unpacked from the
// tracked tarball into node_modules/.cache so the 0.5 page runs exactly what npm has.
const legacyDir = path.resolve('node_modules/.cache/tabula-0.5.0')
if (!existsSync(path.join(legacyDir, 'package/dist/index.js'))) {
	mkdirSync(legacyDir, { recursive: true })
	execFileSync('tar', ['-xzf', path.resolve('compat/fixtures/0.5.0/package.tgz'), '-C', legacyDir])
}

// Run from the repository root (the Playwright webServer sets cwd there).
export default defineConfig({
	root: 'conformance/harness',
	logLevel: 'warn',
	server: { host: '127.0.0.1', port: PORT, strictPort: true, fs: { strict: false } },
	plugins: [feedServer()],
	resolve: { alias: { 'tabula-0.5.0': path.join(legacyDir, 'package/dist/index.js') } },
})
