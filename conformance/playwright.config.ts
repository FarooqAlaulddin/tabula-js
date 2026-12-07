import { defineConfig, devices } from '@playwright/test'
import { PORT } from './vite.config'

// Lane 2: one scenario file against real Chromium, Firefox and WebKit, headless. The
// harness page (conformance/harness) bundles packages/tabula/src and is served by vite
// on loopback only. Tabs are pages of one context, so they share locks and channels.
const origin = `http://127.0.0.1:${PORT}`

export default defineConfig({
	testDir: '.',
	testMatch: /(browser|recipes|mixed|insecure)\.spec\.ts/,
	timeout: 60_000,
	workers: 1,
	fullyParallel: false,
	retries: 0,
	reporter: [['list']],
	outputDir: './test-results',
	use: { baseURL: `${origin}/`, headless: true },
	webServer: {
		command: 'pnpm exec vite --config conformance/vite.config.ts',
		cwd: '..',
		url: `${origin}/`,
		reuseExistingServer: false,
		timeout: 60_000,
	},
	projects: [
		{ name: 'chromium', use: { ...devices['Desktop Chrome'] } },
		{ name: 'firefox', use: { ...devices['Desktop Firefox'] } },
		{ name: 'webkit', use: { ...devices['Desktop Safari'] } },
	],
})
