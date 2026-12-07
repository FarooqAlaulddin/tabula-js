import { expect, it } from 'vitest'
import type { Adapter, Violation } from './adapter'
import { legacy } from './adapter-legacy'
import { v1 } from './adapter-v1'

/**
 * Registers the two tests of one ledger item. `check` is the property P: it asserts its own
 * preconditions with expect(), then returns null when P holds or the observed values when it
 * does not. `violated` must match what 0.5.0 is observed to do, so the 0.5.0 test is a positive
 * assertion of the failure.
 */
export function invariant(
	id: string,
	property: string,
	check: (adapter: Adapter) => Promise<Violation>,
	violated: RegExp,
): void {
	it(`${id}: ${property} holds on 1.0`, async () => {
		const adapter = v1()
		try {
			expect(await check(adapter), 'violation observed on 1.0').toBeNull()
		} finally {
			await adapter.dispose()
		}
	})
	it(`${id}: ${property} is violated on 0.5.0`, async () => {
		const adapter = legacy()
		try {
			const violation = await check(adapter)
			console.info(`[${id}] 0.5.0 observed: ${violation}`)
			expect(violation, 'P must be violated on 0.5.0').not.toBeNull()
			expect(violation).toMatch(violated)
		} finally {
			await adapter.dispose()
		}
	})
}
