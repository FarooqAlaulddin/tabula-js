// Recipe 3: deploy version skew, everywhere.
//
// When one tab learns that the server runs a newer build (for example a schema header
// that differs from the build's fingerprint), every live tab of the app learns it too.
// Tabs that were in the back-forward cache or still initializing miss the broadcast,
// so each tab also checks the server itself at start and when it is restored.
//
// Uses only the public API. See version-skew.md for the reasoning.
import type { Tabula } from '@thinkly/tabula-js'

/** The channel messages this recipe uses. An app's message map includes these. */
export type SkewMessages = {
	'app:outdated': { serverVersion: string }
}

export interface SkewOptions {
	/** This build's version or fingerprint. */
	build: string
	/** Shows the "updated" banner or reloads. Called at most once per tab. */
	onOutdated(serverVersion: string): void
	/** Asks the server for its version (the boot check the app already has). */
	checkServer(): Promise<string>
}

export interface SkewWatch {
	/** Call with the server version seen on any response; broadcasts on a mismatch. */
	report(serverVersion: string): void
	stop(): void
}

export function watchVersionSkew<M extends SkewMessages>(
	app: Tabula<M>,
	options: SkewOptions,
): SkewWatch {
	// The recipe's messages are a subset of the app's map; this view types them.
	const tabs = app as unknown as Tabula<SkewMessages>
	const listening = new AbortController()
	let outdated = false

	const learn = (serverVersion: string) => {
		if (outdated || serverVersion === options.build) return
		outdated = true
		options.onOutdated(serverVersion)
	}

	const report = (serverVersion: string) => {
		if (outdated || serverVersion === options.build) return
		// Send first: onOutdated may reload this tab, and the reload ends the channel.
		tabs.channel.send('app:outdated', { serverVersion })
		learn(serverVersion)
	}

	const check = () => {
		options.checkServer().then(report, () => {
			// The server is unreachable; the next response will report the version.
		})
	}

	tabs.channel.on('app:outdated', ({ serverVersion }) => learn(serverVersion), {
		signal: listening.signal,
	})
	tabs.on('restored', check, { signal: listening.signal })
	check()

	return { report, stop: () => listening.abort() }
}
