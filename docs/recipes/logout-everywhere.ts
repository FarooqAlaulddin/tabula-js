// Recipe 4: logout everywhere.
//
// The tab that logs out tells every other live tab before its own form POST navigates
// away. Tabs that were in the back-forward cache or still initializing miss the
// message, so each tab also checks its session at start and when it is restored.
//
// Uses only the public API. See logout-everywhere.md for the reasoning.
import type { SendResult, Tabula } from '@thinkly/tabula-js'

/** The channel messages this recipe uses. An app's message map includes these. */
export type LogoutMessages = {
	'session:logout': null
}

export interface LogoutOptions {
	/** Clears local data and shows the signed-out page. Called at most once per tab. */
	onLoggedOut(): void
	/** Asks the server whether this tab's session is still valid. */
	checkSession(): Promise<boolean>
}

export interface LogoutWatch {
	/**
	 * Call synchronously in the logout submit handler, before the POST navigates: a
	 * send after the page starts unloading may never leave it.
	 */
	logout(): SendResult
	stop(): void
}

export function logoutEverywhere<M extends LogoutMessages>(
	app: Tabula<M>,
	options: LogoutOptions,
): LogoutWatch {
	// The recipe's messages are a subset of the app's map; this view types them.
	const tabs = app as unknown as Tabula<LogoutMessages>
	const listening = new AbortController()
	let loggedOut = false

	const end = () => {
		if (loggedOut) return
		loggedOut = true
		options.onLoggedOut()
	}

	const check = () => {
		options.checkSession().then(
			(valid) => {
				if (!valid) end()
			},
			() => {
				// The server is unreachable; the next request will fail and re-check.
			},
		)
	}

	tabs.channel.on('session:logout', end, { signal: listening.signal })
	tabs.on('restored', check, { signal: listening.signal })
	check()

	return {
		logout: () => tabs.channel.send('session:logout', null),
		stop: () => listening.abort(),
	}
}
