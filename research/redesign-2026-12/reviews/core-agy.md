### 1. Guarantee Violations

**F1 (blocker)** — [core.ts](../../../packages/tabula/src/core.ts#L1089-L1110) — *Role lock leaked when `claim` signal aborts before grant (G13, G16).*
- **Schedule:** `claim('r', { signal })` queues `locks.request(..., { ifAvailable: true })`; caller aborts `signal` before the grant callback runs. `onGrant` registers `signal.addEventListener('abort', ...)` on an already-aborted signal, which never fires. `claim` returns `{ status: 'claimed' }` and leaks the lock. Same if a `roles.on('change')` listener inside `changed(epoch)` (L1108) aborts `signal` before L1109.
- **Change:** Check `if (signal?.aborted)` at the top of `onGrant` (release `hold`, resolve `{ status: 'aborted' }`), attach the abort listener before `changed(epoch)`, and remove it in `state.end`.

**F2 (blocker)** — [core.ts](../../../packages/tabula/src/core.ts#L991-L1000) — *Leader lock held idle forever after `freeze: 'release-leader'` or steal with two registrations (G15).*
- **Schedule:** Epoch 1 (`release-leader`) runs `reg1` (never/slowly settles) and `reg2` (settles fast). Freeze aborts both (`reg1.run.epoch === epoch1` stays set; `reg2.run` becomes `null`). On resume, `reg2` re-acquires `leaderHold`. Caller calls `reg2.stop()`. `queueLeader()` checks `r.run?.epoch === epoch` (L994): `reg1.run.epoch === epoch1` is still true, so `busy` is `true`, `leaderHold` is not released, and `reg2.stop()` resolves while holding the lock idle. Same after a steal (`'lost'`).
- **Change:** Store `hold: Hold` on `registration.run` and compute `busy` as `r.run?.hold === hold`.

**F3 (blocker)** — [core.ts](../../../packages/tabula/src/core.ts#L457-L468), [core.ts](../../../packages/tabula/src/core.ts#L546-L588) — *`destroy()` and bfcache restore do not await in-flight `endEpoch('suspended')` releases (G9, G13, G14).*
- **Schedule:** (a) Tab holds locks; `pagehide(persisted=true)` calls `void this.endEpoch('suspended')` (L458) and discards its promise; before `hold.done` settles, `destroy()` runs, `endEpoch` returns `Promise.resolve()` because `epoch.ended` is true (L548), so `destroy()` settles and a remounted instance starts while old locks are still held. (b) `pageshow(persisted=true)` calls `runEpoch` while `epoch1`'s locks are still releasing under the same `clientId` (S4 A30), corrupting `byClient` joins.
- **Change:** Chain every `endEpoch` settlement promise onto `this.ending: Promise<void>`; await `this.ending` in `shutdown()` and at the start of `runEpoch()`.

**F4 (blocker)** — [core.ts](../../../packages/tabula/src/core.ts#L493-L515) — *Freeze during `initializing` requests a lock while frozen and publishes empty/vacant reads with no snapshot (G6, G11).*
- **Schedule:** `createTabula()` starts `runEpoch`; `freeze` fires during `probe()` or before `refresh()`. `runEpoch` ignores `this.frozen`: requests the membership lock while frozen (L498), skips `refresh()` (L505→L667), sets `epoch.known = true` and `status = 'active'` (L508–L509) with empty `memberIds`/`roles`. On `resume`, before the async `refresh()` settles, `members.list()` returns `[]` (not `null`), `roles.owner('r')` returns `vacant` (not `unknown`), and `open()` opens a duplicate window. Same if initial `locks.query()` rejects (L680–L682).
- **Change:** Wait for `!this.frozen` before requesting `member` or calling `refresh()`; set `epoch.known = true` only inside `apply()` after a real snapshot succeeds.

**F5 (blocker)** — [runtime.ts](../../../packages/tabula/src/runtime.ts#L63), [runtime.ts](../../../packages/tabula/src/runtime.ts#L104) — *`createTabula()` throws `TypeError` on insecure HTTP (G2, G21).*
- **Input:** Any non-secure origin (`http://192.168.x.x`), where `navigator.locks` is absent and `crypto.randomUUID` is `undefined`. `openEpoch()` calls `g.crypto.randomUUID()` synchronously and throws `TypeError`. Accessing `g.navigator?.locks` in restricted contexts can also throw `SecurityError`.
- **Change:** Add a `crypto.getRandomValues` UUIDv4 fallback in `runtime.ts` and wrap `g.navigator?.locks` access in `try/catch`.

**F6 (major)** — [core.ts](../../../packages/tabula/src/core.ts#L202-L230) — *Listener invoked after its `AbortSignal` aborts or after `destroy()` (G20).*
- **Schedule:** Two listeners `L1`, `L2` (with `{ signal }`) on the same event. `L1` calls `controller.abort()`, `off2()`, or `tab.destroy()`. `emit()` iterates a copy `[...set]` (L220) and `clear()` only clears `this.map` (L229), never checking `set.has(fn)` or `signal.aborted`, so `L2` still runs. `clear()` also leaks `abort` listeners on caller signals.
- **Change:** Track active entries per `Set`, skip `!set.has(entry)` inside `emit()`, and detach all signal listeners in `clear()`.

**F7 (major)** — [core.ts](../../../packages/tabula/src/core.ts#L989-L1001) — *Leader lock leaked until resume if registration stops or finishes while frozen (`freeze: 'keep'`, G15).*
- **Schedule:** Tab (`freeze: 'keep'`) holds leader; freezes; app receives a `channel.on` message while frozen and calls `reg.stop()` (or the task resolves). `queueLeader()` returns at `if (this.frozen) return` (L989) before the release block (L992–L1000). `reg.stop()` resolves while the leader lock stays held.
- **Change:** Move the `!wants && !busy` release block above `if (this.frozen) return`.

**F8 (major)** — [core.ts](../../../packages/tabula/src/core.ts#L1010-L1043) — *Ended/frozen epoch starts leader tasks without holding the lock (G1, G9, G11).*
- **Schedule:** On leader grant, `this.changed(epoch)` (L1011) runs before `this.startTasks(epoch)` (L1012). If a `leader.on('change')` listener (or `reg1.task` with two registrations) triggers `pagehide(persisted=true)` or `freeze` (`release-leader`), `startTasks` still starts tasks with un-aborted signals after `leaderHold` was released.
- **Change:** Guard `startTasks` and each loop iteration with `if (!this.alive(epoch) || this.frozen || epoch.leaderHold?.state !== 'held') return`.

**F9 (major)** — [core.ts](../../../packages/tabula/src/core.ts#L519-L543) — *Untracked `probe()` lock violates teardown and old-epoch isolation (G9, G10, G13).*
- **Schedule:** `destroy()` or `pagehide` runs while `probe()` awaits `locks.query()` (L533) or `locks.request('...:probe')` (L538). `probe()` is not in `epoch.holds` and does not check `alive(epoch)`/`frozen` before L538, so `destroy()` settles before the probe lock finishes, and an ended/destroyed epoch still issues `locks.request`.
- **Change:** Check `this.alive(epoch) && !this.frozen` before L538 and track the probe request in `epoch.holds` (or `this.ending`).

**F10 (major)** — [core.ts](../../../packages/tabula/src/core.ts#L290-L295), [core.ts](../../../packages/tabula/src/core.ts#L502), [core.ts](../../../packages/tabula/src/core.ts#L1002-L1005) — *Pending `leaderHold` rejection wedges leader queue forever; failed `member` grant ignored.*
- **Schedule:** (a) Pending `leaderHold` rejects (non-abort error or race); `wasHeld` is `false`, so `onEnd` is skipped (L294) and `epoch.leaderHold` stays set in `'ended'` state forever, blocking `queueLeader()` at L1002. (b) `runEpoch` ignores the boolean from `await member.granted.promise` (L502) and marks the epoch active without a membership lock.
- **Change:** Clear `epoch.leaderHold` in `hold.done` regardless of `wasHeld`; abort `runEpoch` if `member.granted` resolves `false`.

**F11 (major)** — [core.ts](../../../packages/tabula/src/core.ts#L687), [core.ts](../../../packages/tabula/src/core.ts#L868-L874), [core.ts](../../../packages/tabula/src/core.ts#L1242-L1274) — *`open()` drops confirmation across freeze or times out on resume before refresh.*
- **Schedule:** (a) `{ k: 'o' }` arrives while `refresh()` is in flight; `freeze` fires before `refresh()` loops for `dirty` (L687); `confirmOpen` runs while frozen, reads `UNKNOWN`, and permanently drops `{ k: 'o' }`. (b) Opener freezes past `timeoutMs` while child confirms (queued in `inbox`); on `resume`, the overdue timeout fires before `onResume`'s async `refresh()` settles, returning `timeout` instead of `opened`.
- **Change:** Re-queue `{ k: 'o' }` into `epoch.inbox` if `this.frozen` when `confirmOpen` runs; on `resume`, wait for the first `refresh()` before letting an overdue `open` timeout settle as `timeout`.

**F12 (major)** — [core.ts](../../../packages/tabula/src/core.ts#L509-L515) — *`status` listener destroying/suspending leaks backstop timer and still emits `restored`.*
- **Schedule:** A `tab.on('status', s => { if (s === 'active') tab.destroy() })` listener runs at L509. L510 still schedules a 15 s backstop timer (keeping event loops alive) and on suspend L514–L515 still emit `members`/`restored`.
- **Change:** Check `if (!this.alive(epoch)) return` after `this.setStatus('active')`.

**F13 (minor)** — [core.ts](../../../packages/tabula/src/core.ts#L1256-L1265) — *`open.grace` handle never cleared when role vacates before grace expires.*
- **Schedule:** During `open`, peer B claims without token (starts 1 s `open.grace`), releases at 500 ms; grace fires at 1 s and does not settle; peer C claims at 1.2 s; `if (... || open.grace) return` skips starting a new grace timer, hanging until `timeoutMs`.
- **Change:** Set `open.grace = null` at the start of the grace timer callback.

---

### 2. Untested Interleavings

Not covered by Lane 1, 2, or 3 tests:
- **Breaks:** `freeze` during `initializing` → `resume` (**F4**); 2 registrations + `freeze: 'release-leader'` or `steal` + unsettled `reg1` + `reg2.stop()` (**F2**); `pagehide(persisted=true)` → `destroy()`/`remount` before releases finish (**F3**); `claim` signal abort between request and grant (**F1**); `reg.stop()` / task completion while frozen under `keep` (**F7**); `{ k: 'o' }` + `freeze` during in-flight `refresh()` and overdue `open` timeout on `resume` (**F11**); `destroy()`/`pagehide` during slow `probe()` `query()` (**F9**); sibling listener aborting signal or calling `destroy()` inside `emit()` (**F6**); role owned→vacant→owned during `open()` (**F13**); transient `locks.query()` error during `runEpoch` or `refresh` (**F4**); `leader` lock rejecting while pending (**F10**); `status`/`leader` change listener calling `destroy()`/`pagehide`/`freeze` (**F8, F12**).
- **Coverage gaps (no break found):** `steal` combined with `freeze`/`bfcache`/`remount` (not in `g01-exclusion.test.ts` or `barrier.test.ts`); `barrier.test.ts` only tests `freeze: 'release-leader'` while `lane3/barrier.mjs` only tests `freeze: 'keep'`; `remount` while previous instance has an unsettled leader task.

---

### 3. Contract Disagreements

**F14 (major)** — [core.ts](../../../packages/tabula/src/core.ts#L798), [core.ts](../../../packages/tabula/src/core.ts#L926-L927) — *`members.list()` returns unfrozen live `meta` reference (violates G21).*
- **Input:** `t.members.announce({ a: 1 })`; caller mutates returned `t.members.list()[0].meta.a = 2` (succeeds, mutating stored `this.meta` and future presence broadcasts). `cloneable(meta)` discards its clone.
- **Change:** Store `structuredClone(meta)` and deep-freeze `meta` (and received `presence.meta`) before exposing in `buildMembers`.

**F15 (major)** — [core.ts](../../../packages/tabula/src/core.ts#L1189-L1191), [CONTRACT-v2.md](../../../docs/CONTRACT-v2.md#L150-L151), [CONTRACT-v2.md](../../../docs/CONTRACT-v2.md#L214-L218) — *`locks: 'supported'` + `query: 'unsupported'` returns `not-ready` from `open()` and contradicts G2.*
- **Input:** `query()` throws in probe while `request()` succeeds. G2 states `locks` becomes `unsupported` and `open` returns `unsupported`; L150 says `locks: 'supported', query: 'unsupported'` is possible; `core.ts` makes `open()` return `'not-ready'` permanently.
- **Change:** Return `'unsupported'` from `open()` when `caps?.query === 'unsupported'`, and reconcile CONTRACT-v2 L150 vs L215.

**F16 (major)** — [core.ts](../../../packages/tabula/src/core.ts#L1181), [core.ts](../../../packages/tabula/src/core.ts#L1199), [core.ts](../../../packages/tabula/src/core.ts#L1210), [core.ts](../../../packages/tabula/src/core.ts#L1216) — *Non-`TabulaError` throws and loose URL check in `open()` (violates G21).*
- **Input:** `open('r', null as any)` coerces `String(null)` to relative URL `'https://app.test/null'` instead of throwing `invalid-argument`. A COOP-severed `WindowProxy.focus()` or throwing `window.open()` escapes as raw `DOMException` instead of `TabulaError` (or `blocked`/`already-open`).
- **Change:** Validate `typeof url === 'string' || url instanceof URL`; wrap `focus()` and `runtime.open()` in `attempt`/`safely`.

**F17 (minor)** — [core.ts](../../../packages/tabula/src/core.ts#L508-L515), [core.ts](../../../packages/tabula/src/core.ts#L769-L775) — *Initial/restore snapshot emits `members` (even `null` when unsupported) but never emits `leader` or `roles` changes.*
- **Schedule:** Peer B already holds leader and role `'r'`; tab A mounts (or restores from bfcache after owner changed from B to C) with `leader.on('change')` / `roles.on('change')` registered. Neither fires; conversely with `query: 'unsupported'`, `members.on('change')` fires spuriously with `null`.
- **Change:** Guard L514 with `if (!this.frozen && this.caps?.query === 'supported')`, and either emit `leader`/`role` on transition from `unknown` to known or document in CONTRACT-v2 that initial/restored snapshots only emit `members`.

**F18 (minor)** — [core.ts](../../../packages/tabula/src/core.ts#L169-L180) — *`sameMembers` miscompares NUL in role names and `NaN` in `meta`.*
- **Input:** Role `'a\u0000b'` vs `['a', 'b']` suppresses `members.on('change')`; `announce(NaN)` fires spurious `members.on('change')` on every `publish()`.
- **Change:** Compare `roles` element-by-element and use `Object.is(m.meta, n.meta)`.

**F19 (minor)** — [core.ts](../../../packages/tabula/src/core.ts#L1091-L1094), [core.ts](../../../packages/tabula/src/core.ts#L1302-L1328) — *Precedence mismatches.*
- **Input:** (a) After `destroy()`, `channel.on('', fn)` and `on('bad', fn)` throw `invalid-argument` instead of `destroyed` (unlike `channel.send('', 1)`). (b) While `suspended`/`frozen` with `locks: 'unsupported'`, `claim`/`open` return `unsupported` instead of `not-ready` (CONTRACT-v2 L142–L143).
- **Change:** Call `usable()` before argument checks in `on` wrappers; decide and document `unsupported` vs `not-ready` precedence while suspended/frozen.

---

### 4. Where `memory.ts` Is Kinder Than Real Browsers

**F20 (major)** — [memory.ts](../../../packages/tabula/src/memory.ts#L318-L337), [memory.ts](../../../packages/tabula/src/memory.ts#L525-L534) — *Optimistic `query()` and `enterCache()`.*
- `query()` captures the table synchronously and resolves at `delay = 0` (always finishing before `latency = 1` grants/posts), hiding races where grants, releases, nudges, or `open` timeouts overtake slow IPC `query()` calls. `enterCache()` only checks `holds()` (ignoring pending requests, which block bfcache in Chromium 145/Firefox), drains microtasks before checking eviction, and lacks a Firefox profile (never cached, `pagehide(persisted=false)`).
- **Change:** Give `query()` configurable/random latency (capturing at midpoint), check pending requests in `enterCache()` eviction, and add a `firefox` profile.

**F21 (major)** — [memory.ts](../../../packages/tabula/src/memory.ts#L220-L240), [memory.ts](../../../packages/tabula/src/memory.ts#L341-L360) — *Lock-stepped channel/grant latency and immediate `steal` rejection while frozen.*
- `post()` and `grant()` share identical constant `latency`, imposing global FIFO across all senders and lock-stepping nudges with lock grants. `steal()` rejects the holder via microtask even while `doc.state === 'frozen'`, hiding the Chrome `S4 A29` window where a resumed tab runs a timer tick before seeing `AbortError`.
- **Change:** Add seeded per-delivery jitter to `post()` (preserving per-sender FIFO) and defer `steal` rejection delivery to `doc`'s task queue so frozen tabs observe it after `resume`.

**F22 (major)** — [memory.ts](../../../packages/tabula/src/memory.ts#L449), [memory.ts](../../../packages/tabula/src/memory.ts#L489-L499), [memory.ts](../../../packages/tabula/src/memory.ts#L577-L600) — *Forgiving `WindowProxy`, `open`, reload, and lock-name limits.*
- Never simulates COOP-severed `win.closed`/`win.focus()` throws, cross-origin redirects, `clientId` surviving reload (Chrome 158 S1 A2), named-target reuse after opener reload (S6 A36, where a stale-vacant `open` reloads the live role window), WebKit's >1024-char name rejection (S6 A31), or missing `crypto.randomUUID` on insecure HTTP (**F5**).
- **Change:** Add optional `coop`, `reload()` (preserving `clientId` and named targets), `randomUUID: false` doc option, and WebKit length check.

---

### 5. Hard to Read / Non-Evident Invariants

**F23 (minor)** — [core.ts](../../../packages/tabula/src/core.ts#L648-L654), [core.ts](../../../packages/tabula/src/core.ts#L808-L816) — *Hidden side effect in `watch()` and double nudges.*
- Reading `watch()` alone, it appears to do nothing on peer death except `hold.release()`. Its actual death-notification mechanism (`post('n')` + `refresh()`) is hidden inside `hold()`'s wrapper `onEnd` (L648–L654), which also causes every peer's watcher grant to broadcast redundant `{ k: 'n' }` nudges (`O(N²)` on every tab close) and duplicates `changed()`'s nudge on local releases.
- **Change:** Make `watch()` explicitly pass an `onEnd` that calls `refresh()` (without re-nudging all peers), and remove the premature pre-release nudge in `changed()` when `onEnd` already nudges post-release.

**F24 (minor)** — [core.ts](../../../packages/tabula/src/core.ts#L313), [core.ts](../../../packages/tabula/src/core.ts#L747-L759) — *Unstated preconditions and undefined comment IDs.*
- `publish()` silently relies on G14, no-0.5-coexistence, and no overlapping old-epoch locks for `mine(owner) → VACANT` to be sound. Comments cite undefined codes (`H1`, `H6`, `H10`–`H15`, `F2`, `F13`–`F18`) absent from `CONTRACT-v2.md` and `MASTERPLAN.md`.
- **Change:** State the actual invariant inline and replace opaque IDs with contract guarantee IDs (`G1`–`G22`) or plain explanations.
