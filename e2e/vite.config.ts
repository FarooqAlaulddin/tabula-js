import path from 'node:path'
import { defineConfig } from 'vite'

const packageEntry =
	process.env.TABULA_PACKAGE_ENTRY ?? path.resolve(__dirname, '../packages/tabula/src/index.ts')

export default defineConfig({
	root: path.resolve(__dirname, 'fixtures'),
	resolve: {
		alias: {
			'@thinkly/tabula-js': packageEntry,
		},
	},
	server: {
		host: '127.0.0.1',
		port: 5199,
		strictPort: true,
	},
})
