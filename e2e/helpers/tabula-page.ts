import type { Page } from '@playwright/test'

let nsCounter = 0

export function uniqueNs(prefix = 'e2e'): string {
	return `${prefix}-${Date.now()}-${++nsCounter}`
}

export async function openTab(page: Page, ns: string, query = ''): Promise<void> {
	await page.goto(`/?ns=${ns}${query}`)
	await waitForReady(page)
}

export async function waitForReady(page: Page): Promise<void> {
	await page.waitForFunction(() => document.getElementById('status')?.textContent === 'ready', {
		timeout: 5000,
	})
}

export interface RoleOwner {
	kind: 'owned' | 'vacant' | 'unknown'
	epochId?: string | null
	self?: boolean
}

export interface ClaimOutcome {
	status: string
	claimId?: string
	owner?: RoleOwner
}

/** This tab's instance id: new on every load and on every bfcache restore. */
export async function getEpochId(page: Page): Promise<string> {
	return page.evaluate(() => (window as any).__tabula.epochId())
}

/** The member count, or -1 while the list is unknown (null). */
export async function getMemberCount(page: Page): Promise<number> {
	return page.evaluate(() => (window as any).__tabula.members.list()?.length ?? -1)
}

export async function waitForMemberCount(
	page: Page,
	count: number,
	timeoutMs = 10000,
): Promise<void> {
	await page.waitForFunction(
		(expected) => (window as any).__tabula.members.list()?.length === expected,
		count,
		{ timeout: timeoutMs },
	)
}

export async function getMemberEpochs(page: Page): Promise<string[]> {
	return page.evaluate(() =>
		((window as any).__tabula.members.list() ?? []).map((member: any) => member.epochId),
	)
}

export async function isLeader(page: Page): Promise<boolean> {
	return page.evaluate(() => {
		const owner = (window as any).__tabula.leader.owner()
		return owner.kind === 'owned' && owner.self === true
	})
}

/** The leader's epoch id as this tab sees it, or null while vacant or unknown. */
export async function getLeaderEpoch(page: Page): Promise<string | null> {
	return page.evaluate(() => {
		const owner = (window as any).__tabula.leader.owner()
		return owner.kind === 'owned' ? (owner.epochId ?? null) : null
	})
}

export async function claimRole(page: Page, role: string): Promise<ClaimOutcome> {
	return page.evaluate((name) => (window as any).__claim(name), role)
}

export async function roleOwner(page: Page, role: string): Promise<RoleOwner> {
	return page.evaluate((name) => (window as any).__tabula.roles.owner(name), role)
}

/** True when this tab reads the role as owned by someone. */
export async function hasOwner(page: Page, role: string): Promise<boolean> {
	return (await roleOwner(page, role)).kind === 'owned'
}

export async function destroyTabula(page: Page): Promise<void> {
	await page.evaluate(() => (window as any).__tabula.destroy())
}

export async function getEvents(
	page: Page,
): Promise<Array<{ type: string; [key: string]: unknown }>> {
	return page.evaluate(() => (window as any).__events)
}

export async function getStatus(page: Page): Promise<string> {
	return page.evaluate(() => (window as any).__tabula.status())
}

/** Fires the pagehide a bfcache entry sends, without leaving the page. */
export async function suspendToBfcache(page: Page): Promise<void> {
	await page.evaluate(() => {
		window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))
	})
}

export async function restoreFromBfcache(page: Page): Promise<void> {
	await page.evaluate(() => {
		window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
	})
}

/** How many held (and pending) locks of this namespace exist, for one lock-name suffix. */
export async function lockCounts(
	page: Page,
	ns: string,
	suffix: string,
): Promise<{ held: number; pending: number }> {
	return page.evaluate(
		async ({ namespace, tail }) => {
			const name = `tabula-js:v1:${namespace}:${tail}`
			const snapshot = await navigator.locks.query()
			return {
				held: snapshot.held?.filter((lock) => lock.name === name).length ?? 0,
				pending: snapshot.pending?.filter((lock) => lock.name === name).length ?? 0,
			}
		},
		{ namespace: ns, tail: suffix },
	)
}
