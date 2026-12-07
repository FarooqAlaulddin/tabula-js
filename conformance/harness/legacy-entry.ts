// A page that runs the published 0.5.0 artifact (compat/fixtures/0.5.0/package.tgz,
// extracted by conformance/vite.config.ts), for the mixed-deployment test (G22).
// @ts-expect-error: the extracted 0.5.0 build is resolved by the vite alias only.
import { createWorkspace } from 'tabula-0.5.0'

interface Claimed {
	release(): Promise<void> | void
}
interface Workspace {
	ready: Promise<unknown>
	isLeader(): boolean
	claim(name: string): Promise<{ status: string; handle?: Claimed; owner?: unknown }>
	views: { has(name: string): boolean }
	destroy(): Promise<void> | void
}

let workspace: Workspace | null = null
const handles = new Map<string, Claimed>()
;(window as any).__legacy = {
	async create(namespace: string) {
		workspace = createWorkspace(namespace) as Workspace
		await workspace.ready
		return true
	},
	isLeader: () => workspace?.isLeader() ?? false,
	async claim(role: string) {
		const result = await (workspace as Workspace).claim(role)
		if (result.handle) handles.set(role, result.handle)
		return result.status
	},
	/** The conflict's owner as 0.5 reports it, and whether 0.5's view projection lists the role. */
	async probe(role: string) {
		const result = await (workspace as Workspace).claim(role)
		if (result.handle) {
			await result.handle.release()
			return { status: result.status }
		}
		return {
			status: result.status,
			owner: JSON.parse(JSON.stringify(result.owner ?? null)),
			listed: (workspace as Workspace).views.has(role),
		}
	},
	async release(role: string) {
		await handles.get(role)?.release()
		handles.delete(role)
	},
	async destroy() {
		await workspace?.destroy()
		workspace = null
	},
}
;(window as any).__ready = true
