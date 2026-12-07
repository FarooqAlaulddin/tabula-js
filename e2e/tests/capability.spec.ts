import { expect, test } from '@playwright/test'

// 0.7 never throws for a missing capability: it reports 'unsupported' (docs/MIGRATION.md).
for (const [missing, expected] of [
	['broadcast-channel', { locks: 'supported', query: 'supported', channel: 'unsupported' }],
	['web-locks', { locks: 'unsupported', query: 'unsupported', channel: 'supported' }],
] as const) {
	test(`creation reports ${missing} as unsupported instead of throwing`, async ({ page }) => {
		await page.goto(`/capability.html?missing=${missing}`)
		await expect(page.locator('#status')).toHaveText('loaded')
		const result = await page.evaluate(() => (window as any).__probe())
		expect(result.capabilities).toEqual(expected)
		expect(result.status).toBe('active')
		expect(result.send).toBe(expected.channel === 'unsupported' ? 'unsupported' : 'sent')
		if (expected.locks === 'unsupported') {
			expect(result.claim).toBe('unsupported')
			expect(result.leaderEnd).toBe('unsupported')
		}
	})
}

test('every capability is supported in this browser', async ({ page }) => {
	await page.goto('/?ns=capability-all')
	await page.waitForFunction(() => document.getElementById('status')?.textContent === 'ready')
	expect(await page.evaluate(() => (window as any).__tabula.capabilities())).toEqual({
		locks: 'supported',
		query: 'supported',
		channel: 'supported',
	})
})
