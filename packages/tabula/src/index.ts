import { type Tabula, type TabulaOptions, createTabulaOn } from './core'
import { browserRuntime } from './runtime'

export type {
	Capabilities,
	ClaimResult,
	EndReason,
	ErrorCode,
	LeaderAbortReason,
	LeaderEnd,
	LeaderRegistration,
	ListenOptions,
	Member,
	OpenOptions,
	OpenResult,
	Owner,
	RoleHandle,
	SendResult,
	Status,
	Support,
	Tabula,
	TabulaOptions,
} from './core'
export type { WindowLike } from './runtime'
export { TabulaError } from './core'

/** Creates the Tabula instance for one namespace in this document (docs/CONTRACT-v2.md). */
export function createTabula<M extends object = Record<string, unknown>, P = unknown>(
	options: TabulaOptions,
): Tabula<M, P> {
	return createTabulaOn<M, P>(browserRuntime(), options)
}
