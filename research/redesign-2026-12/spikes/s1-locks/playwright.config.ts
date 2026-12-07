import { defineConfig, devices } from '@playwright/test';
export default defineConfig({
  testDir: '.',
  testMatch: /.*\.spec\.ts/,
  timeout: 60000,
  workers: 1,
  fullyParallel: false,
  retries: 0,
  reporter: [['list']],
  outputDir: './test-results',
  use: { baseURL: 'http://localhost:5301', headless: true },
  webServer: { command: 'node server.mjs', url: 'http://localhost:5301/blank.html', reuseExistingServer: true, cwd: __dirname },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
    { name: 'chrome-real', use: { ...devices['Desktop Chrome'], channel: 'chrome' } },
  ],
});
