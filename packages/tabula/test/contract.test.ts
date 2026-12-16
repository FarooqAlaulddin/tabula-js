import contractText from '../../../docs/CONTRACT-v2.md?raw'
import type {
	ClaimResult,
	ErrorCode,
	LeaderEnd,
	OpenResult,
	SendResult,
	Status,
	Tabula,
	TabulaError,
	TabulaOptions,
} from '../src/core'
import coreText from '../src/core.ts?raw'
import { mount, mountActive, newWorld, rawPort } from './helpers'

const contract = (contractText.match(/```ts\n([\s\S]*?)```/) ?? [])[1] ?? ''
const core = coreText.slice(0, coreText.indexOf('// Helpers'))

/** The string literals in the first capture of `pattern`, sorted; fails if it does not match. */
function literals(text: string, pattern: RegExp): string[] {
	const found = text.match(pattern)
	if (!found?.[1]) throw new Error(`no match for ${pattern}`)
	return [...new Set([...found[1].matchAll(/'([^']+)'/g)].map((m) => m[1] as string))].sort()
}

// Each public union, located in the contract's API block and in core.ts's public types.
const unions: Array<[string, RegExp, RegExp]> = [
	['Support', /type Support = ([^\n]+)/, /export type Support = ([^\n]+)/],
	['Status', /type Status = ([^\n]+)/, /export type Status = ([^\n]+)/],
	['Owner', /type Owner =([\s\S]*?)\ntype /, /export type Owner =([\s\S]*?)\nexport /],
	['EndReason', /type EndReason = ([^\n]+)/, /export type EndReason = ([^\n]+)/],
	[
		'ClaimResult',
		/type ClaimResult =([\s\S]*?)\ninterface /,
		/export type ClaimResult =([\s\S]*?)\nexport /,
	],
	[
		'LeaderAbortReason',
		/type LeaderAbortReason = ([^\n]+)/,
		/export type LeaderAbortReason =([\s\S]*?)\nexport /,
	],
	[
		'LeaderRegistration.done reason',
		/done: Promise<\{ reason: ([^;]+);/,
		/export type LeaderEnd = ([^\n]+)/,
	],
	['OpenResult', /type OpenResult =([\s\S]*?)\n\n/, /export type OpenResult =([\s\S]*?)\nexport /],
	['channel.send result', /send<[^>]*>\([^)]*\): ([^\n]+)/, /export type SendResult = ([^\n]+)/],
	['TabulaError.code', /readonly code: ([^\n]+)/, /export type ErrorCode = ([^\n]+)/],
	['freeze option', /freeze\?: ([^/\n]+)/, /freeze\?: ([^\n]+)/],
]

describe('public result unions match docs/CONTRACT-v2.md section 2', () => {
	it('the contract API block and the core public types were both found', () => {
		expect(contract).toContain('interface Tabula<M, P>')
		expect(core).toContain('export interface Tabula<')
	})

	for (const [name, inContract, inCore] of unions)
		it(`${name}: the same literals in the contract and in core.ts`, () => {
			const expected = literals(contract, inContract)
			expect(expected.length).toBeGreaterThan(0)
			expect(literals(core, inCore)).toEqual(expected)
		})

	it('the named unions are the ones the public API returns', () => {
		type T = Tabula<{ m: number }>
		expectTypeOf<ReturnType<T['channel']['send']>>().toEqualTypeOf<SendResult>()
		expectTypeOf<ReturnType<T['status']>>().toEqualTypeOf<Status>()
		expectTypeOf<Awaited<ReturnType<T['roles']['claim']>>>().toEqualTypeOf<ClaimResult>()
		expectTypeOf<Awaited<ReturnType<T['roles']['open']>>>().toEqualTypeOf<OpenResult>()
		expectTypeOf<
			Awaited<ReturnType<T['leader']['run']>['done']>['reason']
		>().toEqualTypeOf<LeaderEnd>()
		expectTypeOf<TabulaError['code']>().toEqualTypeOf<ErrorCode>()
		expectTypeOf<TabulaOptions['freeze']>().toEqualTypeOf<'keep' | 'release-leader' | undefined>()
	})
})

describe('send works from creation (H10, G19)', () => {
	it('send right after createTabula, before ready, returns sent and is delivered', async () => {
		const w = newWorld()
		const b = await mountActive(w)
		const got: unknown[] = []
		b.t.channel.on('m', (data) => got.push(data))
		const a = mount(w)
		expect(a.t.status()).toBe('initializing')
		expect(a.t.channel.send('m', 1)).toBe('sent')
		await w.settle()
		expect(a.t.status()).toBe('active')
		expect(got).toEqual([1])
	})
})

describe('wire compatibility (CONTRACT-v2 section 2, names)', () => {
	it('an unknown kind and extra keys are ignored; a known kind with extra keys is handled', async () => {
		const w = newWorld()
		const a = await mountActive(w)
		const b = await mountActive(w)
		const raw = rawPort(w.document())
		const events: string[] = []
		a.t.members.on('change', () => events.push('members'))
		a.t.leader.on('change', () => events.push('leader'))
		a.t.roles.on('change', () => events.push('roles'))
		a.t.channel.on('zz', () => events.push('zz'))
		a.t.on('status', () => events.push('status'))
		const errorsBefore = w.errors.length
		const bId = b.t.epochId() as string
		expect(a.t.members.list()?.find((m) => m.epochId === bId)?.visible).toBe(true)

		raw.port.post({ k: 'zz', extra: 1 })
		await w.settle()
		expect(events).toEqual([])
		expect(w.errors.length).toBe(errorsBefore)
		expect(a.t.status()).toBe('active')

		raw.port.post({ k: 'p', e: bId, v: false, m: 'meta', extra: 1 })
		await w.settle()
		expect(w.errors.length).toBe(errorsBefore)
		expect(a.t.members.list()?.find((m) => m.epochId === bId)).toMatchObject({
			visible: false,
			meta: 'meta',
		})
		expect(events).toEqual(['members'])
	})
})
