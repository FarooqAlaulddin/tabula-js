import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { getEpochId, openTab, uniqueNs, waitForMemberCount } from '../helpers/tabula-page'

/** Records every 'ping' this tab receives in window.__pings. */
async function listen(page: Page): Promise<void> {
	await page.evaluate(() => {
		;(window as any).__pings = []
		;(window as any).__tabula.channel.on('ping', (data: unknown, meta: { from: string }) => {
			;(window as any).__pings.push({ data, from: meta.from })
		})
	})
}

test.describe('Channel', () => {
	test('a message reaches the other tab with the sender id, and not the sender', async ({
		context,
	}) => {
		const ns = uniqueNs('channel')
		const pageA = await context.newPage()
		const pageB = await context.newPage()
		await openTab(pageA, ns, '&leader=off')
		await openTab(pageB, ns, '&leader=off')
		await waitForMemberCount(pageA, 2)
		await waitForMemberCount(pageB, 2)
		await listen(pageA)
		await listen(pageB)

		const sent = await pageA.evaluate(() =>
			(window as any).__tabula.channel.send('ping', { at: 1, nested: { list: [1, 2] } }),
		)
		expect(sent).toBe('sent')
		await pageB.waitForFunction(() => (window as any).__pings.length === 1)
		expect(await pageB.evaluate(() => (window as any).__pings)).toEqual([
			{ data: { at: 1, nested: { list: [1, 2] } }, from: await getEpochId(pageA) },
		])
		await pageA.waitForTimeout(300)
		expect(await pageA.evaluate(() => (window as any).__pings)).toEqual([])
	})

	test('ten rapid sends all arrive, in order', async ({ context }) => {
		const ns = uniqueNs('channel-rapid')
		const pageA = await context.newPage()
		const pageB = await context.newPage()
		await openTab(pageA, ns, '&leader=off')
		await openTab(pageB, ns, '&leader=off')
		await waitForMemberCount(pageA, 2)
		await listen(pageB)

		await pageA.evaluate(() => {
			for (let n = 1; n <= 10; n++) (window as any).__tabula.channel.send('ping', { n })
		})
		await pageB.waitForFunction(() => (window as any).__pings.length === 10)
		expect(await pageB.evaluate(() => (window as any).__pings.map((p: any) => p.data.n))).toEqual([
			1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
		])
	})

	test('messages stay inside their namespace', async ({ context }) => {
		const nsA = uniqueNs('channel-iso-a')
		const nsB = uniqueNs('channel-iso-b')
		const sender = await context.newPage()
		const sameNs = await context.newPage()
		const otherNs = await context.newPage()
		await openTab(sender, nsA, '&leader=off')
		await openTab(sameNs, nsA, '&leader=off')
		await openTab(otherNs, nsB, '&leader=off')
		await waitForMemberCount(sender, 2)
		await listen(sameNs)
		await listen(otherNs)

		await sender.evaluate(() => (window as any).__tabula.channel.send('ping', { n: 1 }))
		await sameNs.waitForFunction(() => (window as any).__pings.length === 1)
		await otherNs.waitForTimeout(300)
		expect(await otherNs.evaluate(() => (window as any).__pings)).toEqual([])
	})
})
