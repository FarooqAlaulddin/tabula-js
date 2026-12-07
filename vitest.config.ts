import path from 'node:path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
	resolve: {
		alias: {
			'@legacy': path.resolve(__dirname, 'packages/tabula-legacy/src'),
		},
	},
	test: {
		globals: true,
		environment: 'node',
		exclude: [
			'e2e/**',
			'demo/**',
			'compat/**',
			'conformance/**',
			'lane3/**',
			'research/**',
			'**/node_modules/**',
		],
	},
})
