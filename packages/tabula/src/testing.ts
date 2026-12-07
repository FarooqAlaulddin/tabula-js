import { type Tabula, type TabulaOptions, createTabulaOn } from './core'
import type { MemoryDocument } from './memory'

export type {
	DocumentFaults,
	DocumentOptions,
	EngineProfile,
	WorldOptions,
} from './memory'
export { MemoryDocument, MemoryWindow, World } from './memory'
export { TabulaError } from './core'

/**
 * Creates a Tabula instance inside a simulated document of a memory World. It runs the
 * same core as the browser build; only the runtime (locks, channel, clock, lifecycle)
 * is simulated.
 */
export function createTabula<M extends object = Record<string, unknown>, P = unknown>(
	options: TabulaOptions,
	document: MemoryDocument,
): Tabula<M, P> {
	return createTabulaOn<M, P>(document.runtime, options)
}
