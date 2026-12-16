import { defineConfig, devices } from '@playwright/test'

const headless = process.env.HEADED !== '1'
const common = { headless, baseURL: 'http://localhost:5302' }
export default defineConfig({
	testDir: './tests',
	timeout: 90000,
	retries: 0,
	workers: 1,
	reporter: 'list',
	outputDir: './test-results',
	use: common,
	projects: [
		{
			name: 'chromium',
			use: { viewport: { width: 1280, height: 720 }, ...common, launchOptions: { ignoreDefaultArgs: ['--disable-back-forward-cache'] } },
		},
		{
			name: 'firefox',
			use: { ...devices['Desktop Firefox'], ...common, launchOptions: { firefoxUserPrefs: process.env.FF_BFCACHE === '1' ? { 'browser.sessionhistory.max_total_viewers': 8, 'fission.bfcacheInParent': true, 'docshell.shistory.bfcache.ship': true } : {} } },
		},
		{ name: 'webkit', use: { ...devices['Desktop Safari'], ...common } },
		{
			name: 'chrome-real',
			use: { ...devices['Desktop Chrome'], ...common, channel: 'chrome', launchOptions: { ignoreDefaultArgs: ['--disable-back-forward-cache'] } },
		},
	],
	webServer: { command: 'node server.mjs', port: 5302, reuseExistingServer: true, cwd: __dirname },
})
