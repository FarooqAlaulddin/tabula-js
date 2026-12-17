### 1. Guarantee Violations

**F1 (blocker) — [core.ts](../../../packages/tabula/src/core.ts#L546-L549), [core.ts](../../../packages/tabula/src/core.ts#L457-L460), [core.ts](../../../packages/tabula/src/core.ts#L574-L588)** (`destroy()` settles before locks release; G13, G14)
- **Schedule:** `t` holds locks. `pagehide(persisted=true)` runs `void this.endEpoch('suspended')` (setting `epoch.ended = true` and discarding the release promise) then emits `'status'` `'suspended'`. Calling `t.destroy()` inside that listener or before `hold.done` settles invokes `endEpoch('destroyed')`, which hits `if (epoch.ended) return Promise.resolve()`. `t.destroy()` resolves while locks are still releasing, and a remount `createTabula` starts its `t:` lock on the same `clientId` before teardown finishes.
- **Fix:** Store the release promise on `Epoch` (`epoch.endedPromise`) and return it when `epoch.ended` is already true.

**F2 (blocker) — [core.ts](../../../packages/tabula/src/core.ts#L574-L588), [core.ts](../../../packages/tabula/src/core.ts#L428-L430)** (Remount / re-entrant `destroy()` during synchronous teardown callbacks; G14)
- **Schedule:** `shutdown()` runs `endEpoch` (synchronously aborting `handle.signal` and leader `signal` at lines 560, 563) and emits `'status'` `'destroyed'` (line 580) *before* assigning `this.teardown` and `this.entry.teardown` (lines 583–587). Any `'abort'` or `'status'` listener calling `createTabula({ namespace })` sees `previous.teardown === null` and throws `TabulaError('duplicate')`; calling `t.destroy()` re-enters `shutdown()` and creates a second `teardown`.
- **Fix:** Allocate `teardown` via `deferred<void>()`, assign `this.teardown` and `this.entry.teardown` before `endEpoch`/`setStatus`, and resolve it after `[released, this.after]`.

**F3 (blocker) — [core.ts](../../../packages/tabula/src/core.ts#L604-L611), [core.ts](../../../packages/tabula/src/core.ts#L748-L776), [core.ts](../../../packages/tabula/src/core.ts#L591-L602)** (Two owners believed at once after `resume()` before `refresh()` settles; G1, G6)
- **Schedule:** `A` (`freeze: 'release-leader'`) holds leader, freezes (`onFreeze` clears `leaderHold` and calls `changed` -> `publish`, which returns early at line 749 because `this.frozen` is true, leaving `epoch.leader` as `selfOwner`). `B` takes leader. `A` resumes (`onResume` sets `this.frozen = false` and starts async `refresh()`, without calling `publish`). Until `locks.query()` resolves, `A.leader.owner()` returns `{ kind: 'owned', epochId: A.id, self: true }` while `B` also reads `self: true`. Same for a role released inside a frozen `channel.on` listener or stolen while frozen: `A.roles.owner(r)` reads `self: true` on resume and `A.roles.open(r, ...)` returns `already-open` with no `focus-request`.
- **Fix:** Call `this.publish(epoch)` in `onResume()` before `queueLeader()`/`refresh()`, or update `epoch.leader`/`epoch.roles` while frozen and only defer event emission until `resume`.

**F4 (blocker) — [core.ts](../../../packages/tabula/src/core.ts#L493-L516), [core.ts](../../../packages/tabula/src/core.ts#L667), [core.ts](../../../packages/tabula/src/core.ts#L680-L683)** (Startup/restore `freeze` or `query()` throw sets `epoch.known = true` with no snapshot; G6, G11, G17)
- **Schedule:** `freeze` fires while `runEpoch` awaits `probe()` or `member.granted.promise`: (a) `runEpoch` still calls `this.hold(..., member)` while frozen (violating G11); (b) `await this.refresh()` at line 505 immediately returns `Promise.resolve()` due to `this.frozen` (or catches a `locks.query()` error at lines 680–683), yet line 508 sets `epoch.known = true` and `status = 'active'`. On `resume`, before async `refresh()` settles, `members.list()` returns `[]` (not `null`, missing self), `roles.owner(r)` returns `vacant`, and `roles.open()` opens a duplicate window.
- **Fix:** Wait until `!this.frozen` before requesting `member` and refreshing; gate `known()` on `epoch.applied > 0` and only enter `active` after `apply()` succeeds.

**F5 (blocker) — [core.ts](../../../packages/tabula/src/core.ts#L1098-L1122)** (`claim` leaks lock and returns `claimed` if `options.signal` aborts while `ifAvailable` is in flight; G16)
- **Schedule:** `c = new AbortController(); p = t.roles.claim('r', { signal: c.signal }); c.abort()`. Because `ifAvailable` cannot take `signal`, `onGrant` runs, ignores `signal.aborted`, adds an `abort` listener that never fires (line 1109), posts `'o'`/`'n'`, and resolves `p` with `{ status: 'claimed', handle }` while keeping the role lock held.
- **Fix:** Check `signal?.aborted` in `onGrant` (call `h.release()`, skip handle/posts, resolve `{ status: 'aborted' }`) and in the `!granted` branch; also remove `abort` listeners on end in `claim` (line 1109) and `leader.run` (line 973).

**F6 (major) — [core.ts](../../../packages/tabula/src/core.ts#L202-L231)** (Listener called after its `AbortSignal` aborted or `off()`/`destroy()`)
- **Schedule:** Two listeners `L1`, `L2` on `channel.on('x', ...)` (or `leader`/`roles`/`handle`), with `L2` using `{ signal: c.signal }`. `L1` calls `c.abort()` (or `off2()` or `t.destroy()`). `emit` loops over `[...set]` (line 220), so `L2` still runs. `clear()` (lines 228–230) also leaks `'abort'` listeners on user signals.
- **Fix:** Track `active` per entry (cleared in `off` and `clear`, removing signal listeners on `clear`) and skip inactive/aborted entries inside `emit`.

**F7 (major) — [core.ts](../../../packages/tabula/src/core.ts#L438-L441), [core.ts](../../../packages/tabula/src/core.ts#L462-L470)** (`pageshow(persisted)` bypasses `this.after`; G14)
- **Schedule:** `t1.destroy()` has an async lock release; `t2 = createTabula(...)` suspends (`pagehide(persisted=true)`) and restores (`pageshow(persisted=true)`) before `t1`'s teardown resolves. Line 468 runs `runEpoch` without awaiting `this.after`, starting `t2` concurrently with `t1`'s teardown.
- **Fix:** Chain `pageshow`'s `runEpoch` after `this.after`.

**F8 (major) — [core.ts](../../../packages/tabula/src/core.ts#L989-L1001), [core.ts](../../../packages/tabula/src/core.ts#L1069-L1082)** (`reg.stop()` settles while `leaderHold` remains held if frozen; `busy` holds lock idle across `release-leader` / `lost`; G15)
- **Schedule:** (1) Under `freeze: 'keep'`, `reg.stop()` runs while `frozen` (e.g. inside `channel.on`); `queueLeader()` returns at line 989 without releasing `leaderHold`, so `this.epoch.leaderHold === hold` and `stop()` resolves with the leader lock still held. (2) Under `release-leader` (or `lost`), `reg1` is unsettled (`reg1.run.epoch === epoch`). After resume, `reg2` acquires a *new* `leaderHold` in the same `epoch` and completes; `busy` (`r.run?.epoch === epoch`, line 994) evaluates true for `reg1` and holds the new `leaderHold` idle.
- **Fix:** Release `leaderHold` in `queueLeader()` when `!wants && !busy` even if `this.frozen`, and track `hold: Hold` on `Registration['run']` (`r.run?.hold === hold`).

**F9 (major) — [core.ts](../../../packages/tabula/src/core.ts#L794-L801), [core.ts](../../../packages/tabula/src/core.ts#L854), [core.ts](../../../packages/tabula/src/core.ts#L926-L927)** (`members.list()` returns mutable `meta` aliasing internal state; G21)
- **Input:** `t.members.announce({ n: 1 }); (t.members.list()![0]!.meta as any).n = 2;` succeeds without throwing and mutates `this.meta` (and `presence.meta` for peers).
- **Fix:** Deep-clone and deep-freeze `meta` on `announce()` and `'p'` receipt (preserving `sameMembers` reference equality).

**F10 (major) — [runtime.ts](../../../packages/tabula/src/runtime.ts#L104), [core.ts](../../../packages/tabula/src/core.ts#L484)** (`createTabula()` throws on non-HTTPS HTTP; G2)
- **Input:** Load over `http://192.168.1.5/` (non-secure context): `navigator.locks` and `[SecureContext]` `crypto.randomUUID` are undefined. `openEpoch()` throws `TypeError` instead of yielding `locks: 'unsupported'`.
- **Fix:** Fallback to `crypto.getRandomValues` UUIDv4 in `browserRuntime()`.

**F11 (major) — [core.ts](../../../packages/tabula/src/core.ts#L868-L874), [core.ts](../../../packages/tabula/src/core.ts#L687), [core.ts](../../../packages/tabula/src/core.ts#L1267-L1274)** (`freeze` truncating a dirty `refresh()` drops `'o'` open confirmation)
- **Schedule:** `A` has `refresh()` #1 in flight; child claims `'r'` and sends `'o'`, coalescing onto `epoch.inflight` with `dirty = true`. `A` freezes before query #1 resolves; loop stops on `!this.frozen` (line 687); `confirmOpen` sees `UNKNOWN` and returns; `'o'` is lost, so after resume `open` settles `'owned-unverified'`.
- **Fix:** Buffer pending confirmations across `freeze` or defer `confirmOpen` until a snapshot taken after `'o'` applies.

---
### 2. Untested Interleavings

Missing from [packages/tabula/test/*.test.ts](../../../packages/tabula/test), [scenarios.ts](../../../conformance/scenarios.ts), and barrier.mjs (`lane3/barrier.mjs`, removed 2026-12-16):
- **Break:** `pagehide(persisted)` -> `destroy()`/`remount` before `holds` settle (**F1**); `destroy()` -> synchronous `remount` inside `'abort'`/`'status'` listener (**F2**); `remount` -> `pagehide`/`pageshow` behind slow predecessor (**F7**); `freeze` during `runEpoch` -> `resume` (**F4**); `release-leader` freeze or `release`/`steal` while frozen -> `resume` -> read/`open` before `query()` resolves (**F3** — [local-overlay.test.ts](../../../packages/tabula/test/local-overlay.test.ts#L144) calls `await w.advance(0)` before checking reads, draining 0 ms `query()` first); `claim` + `signal.abort()` while `ifAvailable` is pending (**F5**); sibling `abort()`/`off()`/`destroy()` inside `emit()` (**F6**); `reg1` unsettled across `release-leader`/`lost` + `reg2` completing on new `leaderHold`, and `reg.stop()` while frozen (**F8**); `'o'` + dirty `refresh()` + `freeze` (**F11**); refused `claim` + `pagehide`/`destroy` during `await this.refresh()` (**F12**); `open` -> unverified owner -> release -> second unverified owner (**F12**).
- **Hold by inspection (untested):** two synchronous `claim(role)` calls in one epoch before grant; synchronous `reg.stop()` inside `leader.on('change')` during grant.
- **Suite gaps:** [scenarios.ts](../../../conformance/scenarios.ts) omits `open`, `freeze`/`resume`, `bfcache`, `steal`, `on('change')`, `AbortSignal`, `query: 'unsupported'`, and frozen copies (`m.meta`); barrier.mjs (`lane3/barrier.mjs`, removed 2026-12-16) and [barrier.test.ts](../../../packages/tabula/test/barrier.test.ts) only barrier `roles.claim`, not `runEpoch`, `leader.run` grant/stop, or `'o'`/`'n'` arrival.

---
### 3. Contract Disagreements ([CONTRACT-v2.md](../../../docs/CONTRACT-v2.md))

**F12 (minor) — [core.ts](../../../packages/tabula/src/core.ts#L1091), [core.ts](../../../packages/tabula/src/core.ts#L1120-L1121), [core.ts](../../../packages/tabula/src/core.ts#L1189-L1191), [core.ts](../../../packages/tabula/src/core.ts#L1259-L1264), [core.ts](../../../packages/tabula/src/core.ts#L1288-L1328)**
- `claim` (line 1091) and `open` (line 1189) check `caps.locks === 'unsupported'` before `state !== 'active' || frozen`, returning `'unsupported'` instead of `'not-ready'` while `suspended`, `frozen`, or restoring (`CONTRACT-v2.md` lines 142–143).
- With `locks: 'supported', query: 'unsupported'`, `open` uses `this.known()` (lines 1190–1191), returning `'not-ready'` even though `status() === 'active'` and `ready` resolved.
- `t.on('bad')` and `t.channel.on('', fn)` validate event/name (lines 1294, 1303, 1326) before `usable()`, throwing `'invalid-argument'` instead of `'destroyed'` after `destroy()` (`CONTRACT-v2.md` lines 118–119).
- `claim` `!granted` (lines 1120–1121) omits `if (!this.alive(epoch))` after `await this.refresh()`, returning `'held'`/`unknown` instead of `'not-ready'` if suspended/destroyed mid-query.
- `checkOpen` (lines 1260–1264) never resets `open.grace = null` if the role is vacant at 1,000 ms, forcing a later unverified owner to wait for `timeoutMs`.
- `createTabulaOn` (lines 1288, 1291) uses `??`, silently defaulting `null as any` for `freeze`/`openParam` instead of throwing `'invalid-argument'`.
- Also F3, F4, F9, F10 violate `CONTRACT-v2.md` lines 142–144, 218, 430.
- **Fix:** Order `state !== 'active' || frozen` before `caps.locks`, `usable()` before arg checks, return `'unsupported'` from `open` when `query === 'unsupported'`, re-check `alive(epoch)` after `refresh()`, reset `open.grace = null`, and reject `null` options.

---
### 4. Memory Runtime Gaps ([memory.ts](../../../packages/tabula/src/memory.ts))

**F13 (major) — [memory.ts](../../../packages/tabula/src/memory.ts#L525-L534), [memory.ts](../../../packages/tabula/src/memory.ts#L318-L320), [memory.ts](../../../packages/tabula/src/memory.ts#L17)** (Forbearing bfcache & missing engine rules)
- **Inputs:** `enterCache()` drains microtasks (`await drain()`, line 528) before checking `holds()`, masking slow async teardown, and `holds()` inspects `r.held` only—ignoring pending watchers/leader requests that fail Chromium 145 bfcache (S2 A4). No profile models Firefox's pre-`pagehide` bfcache disqualification (S8 A4) or WebKit's 1024-char lock-name limit (S6 A31).
- **Fix:** Check held *and* pending requests before/after `drain()`, add a `'firefox'` profile rejecting bfcache if any lock/request existed before `pagehide`, and enforce Safari's 1024-char limit.

**F14 (major) — [memory.ts](../../../packages/tabula/src/memory.ts#L220-L240), [memory.ts](../../../packages/tabula/src/memory.ts#L332-L358), [memory.ts](../../../packages/tabula/src/memory.ts#L449), [memory.ts](../../../packages/tabula/src/memory.ts#L489-L499)** (Idealized IPC, `randomUUID`, `openWindow`, and `steal`)
- **Inputs:** `query()` snapshots synchronously and resolves in 0 ms FIFO; `post()` preserves global send order across senders (`latency = 1`); `randomUUID()` uses Node `crypto` (masking **F10**); `openWindow()` ignores `_features` and never models COOP `win.closed`/`focus()` throws; `steal()` rejects frozen docs immediately (`r.reject` microtask runs while frozen).
- **Fix:** Add configurable `query`/channel jitter, `_features`/COOP test hooks, frozen-aware `steal` task scheduling, and a non-secure-context test without `crypto.randomUUID`.

---
### 5. Unclear Invariants

**F15 (minor) — [core.ts](../../../packages/tabula/src/core.ts#L990-L1001), [core.ts](../../../packages/tabula/src/core.ts#L1077-L1079)** (`queueLeader` `wants`/`busy` vs `epoch`, and `stopRegistration` hold diff)
- **Issue:** Comment `H13` does not explain `wants` vs `busy` (`r.run?.epoch === epoch`, which also fails for same-epoch re-runs in **F8**), and `stopRegistration`'s `hold !== this.epoch.leaderHold` relies non-obviously on `queueLeader` clearing `leaderHold` synchronously.
- **Fix:** Bind `run.hold` to the `Hold` instance and extract `releaseLeaderIfIdle(epoch)` with a clear invariant comment.

**F16 (minor) — [core.ts](../../../packages/tabula/src/core.ts#L684), [core.ts](../../../packages/tabula/src/core.ts#L750-L759), [core.ts](../../../packages/tabula/src/core.ts#L1105)** (Opaque bug tags and dead guard)
- **Issue:** `publish` (lines 751–759) maps stale `self` in `snapLeader`/`snapRoles` to `VACANT` without stating that G14 ensures one live `t:` per `clientId`; `refresh` (line 684) checks `seq <= epoch.applied`, which is dead code inside the single-flight `inflight` loop; `claim` (line 1105) cites `F13` instead of explaining that sending `'o'` before `'n'` avoids prematurely arming `checkOpen`'s 1 s timer.
- **Fix:** Replace internal tags (`F13`, `H10`, `H13`, etc.) with brief invariant comments and drop the unreachable `seq <= epoch.applied` check.
