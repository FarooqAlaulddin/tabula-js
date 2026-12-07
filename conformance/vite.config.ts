import { defineConfig } from 'vite'

export const PORT = 54137

// Run from the repository root (the Playwright webServer sets cwd there).
export default defineConfig({
	root: 'conformance/harness',
	logLevel: 'warn',
	server: { host: '127.0.0.1', port: PORT, strictPort: true, fs: { strict: false } },
})
