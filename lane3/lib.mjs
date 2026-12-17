// Raw-CDP driver for real Chrome (--headless=new), adapted from
// research/redesign-2026-12/spikes/s7-freeze-bfcache/lib.mjs.
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
export const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

export class Chrome {
	constructor() {
		this.sessions = new Map()
		this.pending = new Map()
		this.handlers = new Map()
		this.methods = new Map()
		this.id = 0
		this.proc = null
		this.profile = null
		this.ws = null
	}

	/**
	 * Lane 5 can run Chrome visible (`headless: false`) and relaunches on the same `profile`
	 * (kept on close). Lane 3 uses the defaults: headless, a fresh profile removed on close.
	 */
	async launch(
		extraArgs = [],
		{ headless = true, profile = null, startPage = 'about:blank' } = {},
	) {
		this.ownProfile = !profile
		this.profile = profile ?? mkdtempSync(join(tmpdir(), 'lane3-chrome-'))
		// A reused profile still holds the port file of the previous run.
		rmSync(join(this.profile, 'DevToolsActivePort'), { force: true })
		this.args = [
			...(headless ? ['--headless=new'] : []),
			'--remote-debugging-port=0',
			'--remote-debugging-address=127.0.0.1',
			`--user-data-dir=${this.profile}`,
			'--no-first-run',
			'--no-default-browser-check',
			...extraArgs,
			// A start URL makes Chrome skip session restore: a restore launch passes null.
			...(startPage ? [startPage] : []),
		]
		this.proc = spawn(CHROME, this.args, { stdio: 'ignore', detached: true })
		this.pid = this.proc.pid
		let port = ''
		let path = ''
		for (let i = 0; i < 150 && !port; i++) {
			try {
				const lines = readFileSync(join(this.profile, 'DevToolsActivePort'), 'utf8').split('\n')
				port = lines[0]
				path = lines[1]
			} catch {}
			if (!port) await sleep(200)
		}
		if (!port) throw new Error('Chrome did not publish DevToolsActivePort')
		this.port = port
		this.ws = new WebSocket(`ws://127.0.0.1:${port}${path}`)
		await new Promise((resolve, reject) => {
			this.ws.onopen = resolve
			this.ws.onerror = reject
		})
		this.ws.onmessage = (message) => {
			const data = JSON.parse(message.data)
			if (data.id && this.pending.has(data.id)) {
				const { resolve, reject } = this.pending.get(data.id)
				this.pending.delete(data.id)
				if (data.error)
					reject(
						new Error(`${data.error.message} (${data.error.code}) in ${this.methods.get(data.id)}`),
					)
				else resolve(data.result)
			} else if (data.method) {
				for (const fn of this.handlers.get(data.method) ?? []) fn(data.params, data.sessionId)
			}
		}
		this.version = (await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()).Browser
		await this.send('Target.setDiscoverTargets', { discover: true })
		return this
	}

	on(method, fn) {
		const set = this.handlers.get(method) ?? new Set()
		set.add(fn)
		this.handlers.set(method, set)
		return () => set.delete(fn)
	}

	send(method, params, sessionId) {
		return new Promise((resolve, reject) => {
			const id = ++this.id
			const timer = setTimeout(() => {
				this.pending.delete(id)
				reject(new Error(`CDP timeout: ${method}`))
			}, 20000)
			this.methods.set(id, method)
			this.pending.set(id, {
				resolve: (value) => {
					clearTimeout(timer)
					resolve(value)
				},
				reject: (error) => {
					clearTimeout(timer)
					reject(error)
				},
			})
			this.ws.send(JSON.stringify({ id, method, params: params ?? {}, sessionId }))
		})
	}

	async attach(targetId) {
		if (this.sessions.has(targetId)) return this.sessions.get(targetId)
		const { sessionId } = await this.send('Target.attachToTarget', { targetId, flatten: true })
		this.sessions.set(targetId, sessionId)
		return sessionId
	}

	async detach(targetId) {
		const sessionId = this.sessions.get(targetId)
		if (!sessionId) return
		this.sessions.delete(targetId)
		try {
			await this.send('Target.detachFromTarget', { sessionId })
		} catch {}
	}

	/** Runtime.evaluate in the page; the value must be JSON. */
	async ev(page, expression, options = {}) {
		const sessionId = await this.attach(page.targetId)
		const result = await this.send(
			'Runtime.evaluate',
			{
				expression,
				awaitPromise: options.await !== false,
				returnByValue: true,
				userGesture: !!options.gesture,
			},
			sessionId,
		)
		if (result.exceptionDetails) {
			const d = result.exceptionDetails
			throw new Error(`page exception: ${d.exception?.description ?? d.text}`)
		}
		return result.result.value
	}

	async newPage(url) {
		const { targetId } = await this.send('Target.createTarget', { url, newWindow: false })
		const page = { targetId }
		for (let i = 0; i < 100; i++) {
			try {
				if ((await this.ev(page, 'document.readyState')) === 'complete') return page
			} catch {}
			await sleep(100)
		}
		throw new Error(`page did not load: ${url}`)
	}

	/**
	 * Brings page to the front and waits until it reads visible and every page in `hidden`
	 * reads hidden: a tab switch reaches each renderer asynchronously, so no fixed sleep is
	 * long enough. Throws if the visibility is not reached within `ms`.
	 */
	async activate(page, hidden = [], ms = 5000) {
		await this.send('Target.activateTarget', { targetId: page.targetId })
		// a page that is loading (a discarded tab coming back) cannot answer yet: read again
		const state = (p) =>
			this.ev(p, 'document.visibilityState').catch((e) => `unreadable (${e.message})`)
		const t0 = Date.now()
		for (;;) {
			const front = await state(page)
			const back = await Promise.all(hidden.map(state))
			if (front === 'visible' && back.every((v) => v === 'hidden')) return
			if (Date.now() - t0 > ms)
				throw new Error(`activate: front ${front}, back [${back.join(', ')}] after ${ms} ms`)
			await sleep(50)
		}
	}

	async targets() {
		return (await this.send('Target.getTargets')).targetInfos
	}

	async targetExists(targetId) {
		return (await this.targets()).some((t) => t.targetId === targetId)
	}

	async closePage(page) {
		this.sessions.delete(page.targetId)
		try {
			await this.send('Target.closeTarget', { targetId: page.targetId })
		} catch {}
	}

	/** Real freeze: Page.setWebLifecycleState frozen (S7). The caller asserts the freeze event. */
	async freeze(page) {
		const sessionId = await this.attach(page.targetId)
		await this.send('Page.enable', {}, sessionId)
		await this.send('Page.setWebLifecycleState', { state: 'frozen' }, sessionId)
	}

	async resume(page) {
		const sessionId = await this.attach(page.targetId)
		await this.send('Page.setWebLifecycleState', { state: 'active' }, sessionId)
	}

	/** bfcache round trip (S7 X1B): navigate away same-origin, then back by history entry. */
	async bfcacheAway(page, awayUrl) {
		const sessionId = await this.attach(page.targetId)
		await this.send('Page.enable', {}, sessionId)
		await this.send('Page.navigate', { url: awayUrl }, sessionId)
	}

	async bfcacheBack(page) {
		const sessionId = await this.attach(page.targetId)
		const history = await this.send('Page.getNavigationHistory', {}, sessionId)
		await this.send(
			'Page.navigateToHistoryEntry',
			{ entryId: history.entries[history.currentIndex - 1].id },
			sessionId,
		)
	}

	/** Renderer crash. Resolves when Chrome reports the target crashed; the caller closes it. */
	async crash(page) {
		const sessionId = await this.attach(page.targetId)
		const crashed = new Promise((resolve) => {
			const off = this.on('Target.targetCrashed', (params) => {
				if (params.targetId === page.targetId) {
					off()
					resolve(true)
				}
			})
			setTimeout(() => resolve(false), 5000)
		})
		this.send('Page.crash', {}, sessionId).catch(() => {})
		return crashed
	}

	/** A real mouse click at (x, y), the S5/S6 way to get a genuine user gesture. */
	async click(page, x, y) {
		const sessionId = await this.attach(page.targetId)
		const base = { x, y, button: 'left', clickCount: 1 }
		await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }, sessionId)
		await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...base }, sessionId)
		await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...base }, sessionId)
	}

	/** Closes the browser, then kills only the process group this client spawned. */
	async close() {
		try {
			await Promise.race([this.send('Browser.close'), sleep(2000)])
		} catch {}
		await sleep(500)
		if (this.proc && this.proc.exitCode === null) {
			try {
				process.kill(-this.proc.pid, 'SIGTERM')
			} catch {}
			await sleep(800)
			try {
				process.kill(-this.proc.pid, 'SIGKILL')
			} catch {}
		}
		try {
			this.ws?.close()
		} catch {}
		if (this.profile && this.ownProfile) rmSync(this.profile, { recursive: true, force: true })
	}
}
