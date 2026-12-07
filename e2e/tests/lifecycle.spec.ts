import { expect, test } from '@playwright/test'
import {
	getEpochId,
	getMemberCount,
	getStatus,
	isLeader,
	openTab,
	restoreFromBfcache,
	suspendToBfcache,
	uniqueNs,
	waitForMemberCount,
	waitForReady,
} from '../helpers/tabula-page'

test.describe('Lifecycle and instance identity', () => {
	test('an instance id is new on every load, in every tab', async ({ context }) => {
		const ns = uniqueNs('epoch-identity')
		const opener = await context.newPage()
		await openTab(opener, ns)
		const openerId = await getEpochId(opener)

		const popupPromise = context.waitForEvent('page')
		await opener.evaluate((namespace) => {
			window.open(`/?ns=${namespace}`)
		}, ns)
		const popup = await popupPromise
		await waitForReady(popup)
		const popupId = await getEpochId(popup)
		expect(popupId).not.toBe(openerId)

		await popup.reload()
		await waitForReady(popup)
		expect(await getEpochId(popup)).not.toBe(popupId)
		expect(await getEpochId(popup)).not.toBe(openerId)
		// The opener is a different document and keeps its own id.
		expect(await getEpochId(opener)).toBe(openerId)
	})

	test('a second instance for a live namespace in one document is refused', async ({ page }) => {
		const ns = uniqueNs('duplicate')
		await openTab(page, ns)
		const error = await page.evaluate((namespace) => {
			try {
				;(window as any).__createTabula({ namespace })
				return null
			} catch (e: any) {
				return { name: e.name, code: e.code }
			}
		}, ns)
		expect(error).toEqual({ name: 'TabulaError', code: 'duplicate' })
		expect(await getStatus(page)).toBe('active')
	})

	test('persisted pagehide suspends and pageshow restores a new epoch of the same instance', async ({
		context,
	}) => {
		const ns = uniqueNs('bfcache')
		const page = await context.newPage()
		const other = await context.newPage()
		await Promise.all([openTab(page, ns), openTab(other, ns)])
		await Promise.all([waitForMemberCount(page, 2), waitForMemberCount(other, 2)])
		await expect
			.poll(() => page.evaluate(() => (window as any).__leaderLifecycle.setupCount))
			.toBeLessThanOrEqual(1)
		await expect.poll(async () => [await isLeader(page), await isLeader(other)]).toContain(true)
		const holder = (await isLeader(page)) ? page : other
		const peer = holder === page ? other : page
		const holderId = await getEpochId(holder)
		expect(await holder.evaluate(() => (window as any).__leaderLifecycle.setupCount)).toBe(1)

		await suspendToBfcache(holder)
		await expect.poll(() => getStatus(holder)).toBe('suspended')
		// Reads are unknown while suspended, and sends say so.
		expect(await holder.evaluate(() => (window as any).__tabula.members.list())).toBeNull()
		expect(await holder.evaluate(() => (window as any).__tabula.channel.send('ping', {}))).toBe(
			'suspended',
		)
		// The task ended with the suspension, and the peer took leadership over.
		expect(await holder.evaluate(() => ({ ...(window as any).__leaderLifecycle }))).toMatchObject({
			setupCount: 1,
			cleanupCount: 1,
			reasons: ['suspended'],
		})
		await expect
			.poll(() => peer.evaluate(() => (window as any).__tabula.leader.owner().self))
			.toBe(true)

		await restoreFromBfcache(holder)
		await expect.poll(() => getStatus(holder)).toBe('active')
		expect(await getEpochId(holder)).not.toBe(holderId)
		expect(
			await holder.evaluate(
				() => (window as any).__events.filter((e: any) => e.type === 'restored').length,
			),
		).toBe(1)
		await Promise.all([waitForMemberCount(holder, 2), waitForMemberCount(peer, 2)])
		expect(await getMemberCount(holder)).toBe(2)
	})
})
