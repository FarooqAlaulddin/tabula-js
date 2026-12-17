// Lane 5 driver: real Firefox (headless unless asked) over WebDriver BiDi (adapted from the S8 spike,
// research/redesign-2026-12/spikes/s8-firefox-bidi/lib.mjs). A profile can be kept and
// reused, so a force-quit run can relaunch on it.
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
export const FIREFOX = '/Applications/Firefox.app/Contents/MacOS/firefox'

const prefs = {
	// The installed app must not update itself during a run.
	'app.update.auto': false,
	'app.update.enabled': false,
	'app.update.staging.enabled': false,
	'app.update.background.enabled': false,
	'app.update.service.enabled': false,
	// The remote agent's recommended prefs turn the popup blocker off; lane 5 wants Firefox's default.
	'dom.disable_open_during_load': true,
	// Restore the last session after a crash or a kill without asking.
	'browser.sessionstore.resume_from_crash': true,
	'browser.sessionstore.max_resumed_crashes': 3,
	'browser.startup.page': 3,
}

export class Firefox {
	constructor() {
		this.pending = new Map()
		this.id = 0
	}

	/** Headless by default: a run must not open windows on the user's screen. */
	async launch({ port = 5418, profile = null, headless = true, extraPrefs = {} } = {}) {
		this.ownProfile = !profile
		this.profile = profile ?? mkdtempSync(join(tmpdir(), 'lane5-ff-'))
		writeFileSync(
			join(this.profile, 'user.js'),
			Object.entries({ ...prefs, ...extraPrefs })
				.map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`)
				.join('\n'),
		)
		this.args = [
			...(headless ? ['--headless'] : []),
			'--no-remote',
			'--remote-debugging-port',
			String(port),
			'--profile',
			this.profile,
		]
		const env = headless ? { ...process.env, MOZ_HEADLESS: '1' } : process.env
		this.proc = spawn(FIREFOX, this.args, { stdio: 'ignore', detached: true, env })
		this.pid = this.proc.pid
		let ws = null
		// Firefox can re-exec itself on a fresh profile: poll the port, not the pid.
		for (let i = 0; i < 150 && !ws; i++) {
			await sleep(200)
			try {
				const w = new WebSocket(`ws://127.0.0.1:${port}/session`)
				await new Promise((resolve, reject) => {
					w.onopen = resolve
					w.onerror = reject
				})
				ws = w
			} catch {}
		}
		if (!ws) throw new Error('Firefox did not open its BiDi port')
		this.ws = ws
		ws.onmessage = (m) => {
			const d = JSON.parse(m.data)
			if (d.type === 'event') return
			const p = this.pending.get(d.id)
			if (!p) return
			this.pending.delete(d.id)
			d.type === 'error' ? p.reject(new Error(`${d.error}: ${d.message}`)) : p.resolve(d.result)
		}
		const s = await this.send('session.new', { capabilities: { alwaysMatch: {} } })
		this.version = s.capabilities.browserVersion
		return this
	}

	send(method, params = {}, ms = 30000) {
		return new Promise((resolve, reject) => {
			const id = ++this.id
			const timer = setTimeout(() => {
				this.pending.delete(id)
				reject(new Error(`BiDi timeout: ${method}`))
			}, ms)
			this.pending.set(id, {
				resolve: (v) => {
					clearTimeout(timer)
					resolve(v)
				},
				reject: (e) => {
					clearTimeout(timer)
					reject(e)
				},
			})
			this.ws.send(JSON.stringify({ id, method, params }))
		})
	}

	async newTab(url) {
		const { context } = await this.send('browsingContext.create', { type: 'tab' })
		if (url) await this.nav(context, url)
		return context
	}

	nav(context, url) {
		return this.send('browsingContext.navigate', { context, url, wait: 'complete' })
	}

	activate(context) {
		return this.send('browsingContext.activate', { context })
	}

	async close(context) {
		try {
			await this.send('browsingContext.close', { context })
		} catch {}
	}

	async tree() {
		return (await this.send('browsingContext.getTree', {})).contexts
	}

	/** Evaluates an expression whose value is JSON (awaited if a promise). */
	async ev(context, expr) {
		const r = await this.send('script.evaluate', {
			expression: `(async () => JSON.stringify(await (${expr})))()`,
			target: { context },
			awaitPromise: true,
			resultOwnership: 'none',
		})
		if (r.type === 'exception') throw new Error(`page exception: ${r.exceptionDetails?.text ?? ''}`)
		return r.result.type === 'string' ? JSON.parse(r.result.value) : null
	}

	/** A trusted mouse click on the element's centre, through WebDriver BiDi input. */
	async click(context, selector) {
		const r = await this.ev(
			context,
			`(() => { const b = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) } })()`,
		)
		await this.send('input.performActions', {
			context,
			actions: [
				{
					type: 'pointer',
					id: 'mouse',
					parameters: { pointerType: 'mouse' },
					actions: [
						{ type: 'pointerMove', x: r.x, y: r.y },
						{ type: 'pointerDown', button: 0 },
						{ type: 'pointerUp', button: 0 },
					],
				},
			],
		})
	}

	/** Kills the browser at once (no shutdown), as a force-quit does. The profile is kept. */
	kill() {
		try {
			this.ws?.close()
		} catch {}
		try {
			process.kill(-this.pid, 'SIGKILL')
		} catch {}
		spawnSync('pkill', ['-9', '-f', `profile ${this.profile}`])
	}

	async shutdown() {
		try {
			await this.send('browser.close', {}, 3000)
		} catch {}
		await sleep(800)
		this.kill()
		await sleep(300)
		if (this.ownProfile) rmSync(this.profile, { recursive: true, force: true })
	}
}
