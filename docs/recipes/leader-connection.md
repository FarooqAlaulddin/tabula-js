# Recipe 1: one server connection through the leader

Source: [leader-connection.ts](./leader-connection.ts).

N tabs that each open an `EventSource` make N server connections and N reads of the
same feed. With this recipe one tab, the leader, holds the connection and relays every
event to the others on the channel.

## How it works

- **Gate.** The recipe shares the connection only when `capabilities()` reports
  `locks`, `query` and `channel` all `supported`. Otherwise each tab connects on its
  own, as it would without Tabula (`mode: 'direct'`). With locks but no channel, one
  leader would hold the stream and the others would hear nothing.
- **Leader task.** `leader.run` runs the task in one tab at a time. The task opens
  the connection and relays each event with `channel.send('feed:event', event)`.
  When its `signal` aborts, the first statement of the handler closes the connection.
- **Duplicates are dropped by id.** Every tab, the leader included, applies an event
  only when its id is above the last id it applied. A handover can overlap: a resumed
  old leader and the new leader may both deliver events for a moment, and a cursor
  catch-up may repeat an event. Both are harmless.
- **Cursor.** Followers hold the last event id because the leader relays every event.
  A new leader that has none (it joined after the last event) asks its peers with
  `feed:cursor-request` and waits a short bounded time (`cursorWaitMs`, default
  300 ms). With no answer it connects with `null`: the server's re-anchor path, never
  "from the beginning" silently.
- **Freeze.** Create the instance with `freeze: 'release-leader'`. A frozen
  background leader would otherwise keep the leader lock while its connection stalls.
  Chrome fires `freeze`; Firefox and Safari do not, and there a hidden leader keeps the
  stream, as a single tab would today.
- **Hidden leaders.** Browsers throttle timers in hidden tabs, not the delivery of
  server-sent events. The recipe has no timer on the event path. If the connection
  drops, the transport reconnects from the cursor; the server resumes by cursor, not
  by a client timer.
- **Yield.** There is no `yield()`. To hand the connection to another tab,
  `yieldLeadership()` calls `stop()` and then `run()` again: the new request queues
  behind tabs that are already waiting (the Web Locks queue is FIFO), and comes back
  to this tab if none is.

## Limits

- `claimId` is not a fence. If two connections overlapping for a moment is not
  acceptable on the server side, the server must arbitrate (see G12 in the contract).
- A tab in the back-forward cache or frozen hears nothing; after `restored` it applies
  only events newer than its cursor.
