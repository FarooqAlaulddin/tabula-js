### x1a-cdp Chrome/158.0.8127.108
| # | visA | freeze ev | resume ev | freeze ms | A ticks in freeze | precond | A resolved/request-then/posted (ms after freeze ev) | B granted before resume | B grant latency ms (from freeze ev) | B nudge before resume | B nudge ms after freeze | A cb-end ms | err |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | hidden | true | true | 3002 | 0 | true | 0/0/0 | true | 0 | true | 0 | 0 |  |
| 2 | hidden | true | true | 3001 | 0 | true | 0/1/1 | true | 1 | true | 1 | 0 |  |
| 3 | hidden | true | true | 3002 | 0 | true | 0/0/0 | true | 0 | true | 0 | 0 |  |
| 4 | hidden | true | true | 3003 | 0 | true | 0/0/0 | true | 0 | true | 0 | 0 |  |
| 5 | hidden | true | true | 3004 | 0 | true | 1/1/1 | true | 1 | true | 1 | 1 |  |
| 6 | hidden | true | true | 3004 | 0 | true | 0/0/0 | true | 1 | true | 1 | 0 |  |
| 7 | hidden | true | true | 3004 | 0 | true | 1/1/1 | true | 1 | true | 1 | 1 |  |
| 8 | hidden | true | true | 3004 | 0 | true | 0/0/0 | true | 0 | true | 1 | 0 |  |
| 9 | hidden | true | true | 3003 | 0 | true | 0/0/1 | true | 1 | true | 1 | 0 |  |
| 10 | hidden | true | true | 3003 | 0 | true | 0/0/0 | true | 1 | true | 1 | 0 |  |
| 11 | hidden | true | true | 3003 | 0 | true | 0/0/0 | true | 0 | true | 0 | 0 |  |
| 12 | hidden | true | true | 3003 | 0 | true | 0/0/0 | true | 1 | true | 1 | 0 |  |
| 13 | hidden | true | true | 3002 | 0 | true | 0/0/0 | true | 0 | true | 0 | 0 |  |
| 14 | hidden | true | true | 3000 | 0 | true | 0/0/0 | true | 0 | true | 0 | 0 |  |
| 15 | hidden | true | true | 3004 | 0 | true | 0/0/0 | true | 1 | true | 1 | 0 |  |
| 16 | hidden | true | true | 3003 | 0 | true | 0/1/1 | true | 1 | true | 1 | 0 |  |
| 17 | hidden | true | true | 3003 | 0 | true | 0/1/1 | true | 1 | true | 1 | 0 |  |
| 18 | hidden | true | true | 3004 | 0 | true | 0/0/1 | true | 1 | true | 1 | 0 |  |
| 19 | hidden | true | true | 3002 | 0 | true | 0/0/0 | true | 0 | true | 0 | 0 |  |
| 20 | hidden | true | true | 3002 | 0 | true | 0/0/0 | true | 0 | true | 0 | 0 |  |

### x1a-discards Chrome/158.0.8127.108
| # | visA | freeze ev | resume ev | freeze ms | A ticks in freeze | precond | A resolved/request-then/posted (ms after freeze ev) | B granted before resume | B grant latency ms (from freeze ev) | B nudge before resume | B nudge ms after freeze | A cb-end ms | err |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | hidden | true | true | 3010 | 0 | true | 0/0/0 | true | 0 | true | 1 | 0 |  |
| 2 | hidden | true | true | 3008 | 0 | true | 0/0/0 | true | 0 | true | 0 | 0 |  |
| 3 | hidden | true | true | 3005 | 0 | true | 0/1/1 | true | 1 | true | 1 | 0 |  |
| 4 | hidden | true | true | 3005 | 0 | true | 0/0/0 | true | 0 | true | 1 | 0 |  |
| 5 | hidden | true | true | 3008 | 0 | true | 0/0/0 | true | 1 | true | 1 | 0 |  |

### x1b
| # | pagehide persisted | pageshow persisted (goBack) | documents loaded | B granted before nav | B grant latency ms (from navigate) | B granted by 3s | A held-count after back | A released-count | notRestoredReasons | err |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | [true] | [false,true] | 1 | false | 3 | true | 5 | 3 | null |  |
| 2 | [true] | [false,true] | 1 | false | 3 | true | 5 | 3 | null |  |
| 3 | [true] | [false,true] | 1 | false | 3 | true | 5 | 3 | null |  |
| 4 | [true] | [false,true] | 1 | false | 3 | true | 5 | 3 | null |  |
| 5 | [true] | [false,true] | 1 | false | 4 | true | 5 | 3 | null |  |
| 6 | [true] | [false,true] | 1 | false | 3 | true | 5 | 3 | null |  |
| 7 | [true] | [false,true] | 1 | false | 3 | true | 5 | 3 | null |  |
| 8 | [true] | [false,true] | 1 | false | 3 | true | 5 | 3 | null |  |
| 9 | [true] | [false,true] | 1 | false | 4 | true | 5 | 3 | null |  |
| 10 | [true] | [false,true] | 1 | false | 3 | true | 5 | 3 | null |  |
| 11 | [true] | [false,true] | 1 | false | 3 | true | 5 | 3 | null |  |
| 12 | [true] | [false,true] | 1 | false | 3 | true | 5 | 3 | null |  |
| 13 | [true] | [false,true] | 1 | false | 3 | true | 5 | 3 | null |  |
| 14 | [true] | [false,true] | 1 | false | 4 | true | 5 | 3 | null |  |
| 15 | [true] | [false,true] | 1 | false | 3 | true | 5 | 3 | null |  |
| 16 | [true] | [false,true] | 1 | false | 3 | true | 5 | 3 | null |  |
| 17 | [true] | [false,true] | 1 | false | 8 | true | 5 | 3 | null |  |
| 18 | [true] | [false,true] | 1 | false | 4 | true | 5 | 3 | null |  |
| 19 | [true] | [false,true] | 1 | false | 9 | true | 5 | 3 | null |  |
| 20 | [true] | [false,true] | 1 | false | 4 | true | 5 | 3 | null |  |

### x1b-control
| # | pagehide persisted | pageshow persisted (goBack) | documents loaded | B granted before nav | B grant latency ms (from navigate) | B granted by 3s | A held-count after back | A released-count | notRestoredReasons | err |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | [true] | [false,true] | 1 | false |  | false | 3 | 0 | null |  |
| 2 | [true] | [false,true] | 1 | false |  | false | 3 | 0 | null |  |
| 3 | [true] | [false,true] | 1 | false |  | false | 3 | 0 | null |  |

### x2
| # | vis A/B/C | freeze ms | A ticks in freeze | precond | C watcher grant ms after B close | D query during freeze: t/B | A holds t/B per query (clientId == A self) | A watch-granted ms after resume | A nudges (count, ordered, before resume) | C nudges | err |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | hidden/hidden/hidden | 4999 | 0 | false | 3 | shared x1 pend=0 | true | 0 | 10, true, 10 | 10 |  |
| 2 | hidden/hidden/hidden | 5001 | 0 | true | 5 | shared x1 pend=0 | true | 1 | 10, true, 10 | 10 |  |
| 3 | hidden/hidden/hidden | 5002 | 0 | true | 8 | shared x1 pend=0 | true | 0 | 10, true, 10 | 10 |  |
| 4 | hidden/hidden/hidden | 5001 | 0 | true | 3 | shared x1 pend=0 | true | 0 | 10, true, 10 | 10 |  |
| 5 | hidden/hidden/hidden | 5001 | 0 | true | 5 | shared x1 pend=0 | true | 0 | 10, true, 10 | 10 |  |
| 6 | hidden/hidden/hidden | 5001 | 0 | true | 6 | shared x1 pend=0 | true | 0 | 10, true, 10 | 10 |  |
| 7 | hidden/hidden/hidden | 5000 | 0 | true | 7 | shared x1 pend=0 | true | 0 | 10, true, 10 | 10 |  |
| 8 | hidden/hidden/hidden | 5003 | 0 | true | 3 | shared x1 pend=0 | true | 1 | 10, true, 10 | 10 |  |
| 9 | hidden/hidden/hidden | 5003 | 0 | true | 8 | shared x1 pend=0 | true | 0 | 10, true, 10 | 10 |  |
| 10 | hidden/hidden/hidden | 4999 | 0 | false | 3 | shared x1 pend=0 | true | 0 | 10, true, 10 | 10 |  |
| 11 | hidden/hidden/hidden | 5002 | 0 | true | 3 | shared x1 pend=0 | true | 0 | 10, true, 10 | 10 |  |
| 12 | hidden/hidden/hidden | 5000 | 0 | true | 10 | shared x1 pend=0 | true | 0 | 10, true, 10 | 10 |  |
| 13 | hidden/hidden/hidden | 5002 | 0 | true | 8 | shared x1 pend=0 | true | 0 | 10, true, 10 | 10 |  |
| 14 | hidden/hidden/hidden | 5002 | 0 | true | 2 | shared x1 pend=0 | true | 1 | 10, true, 10 | 10 |  |
| 15 | hidden/hidden/hidden | 5000 | 0 | true | 2 | shared x1 pend=0 | true | 1 | 10, true, 10 | 10 |  |
| 16 | hidden/hidden/hidden | 4999 | 0 | false | 9 | shared x1 pend=0 | true | 0 | 10, true, 10 | 10 |  |
| 17 | hidden/hidden/hidden | 5001 | 0 | true | 8 | shared x1 pend=0 | true | 1 | 10, true, 10 | 10 |  |
| 18 | hidden/hidden/hidden | 5002 | 0 | true | 4 | shared x1 pend=0 | true | 1 | 10, true, 10 | 10 |  |
| 19 | hidden/hidden/hidden | 5002 | 0 | true | 5 | shared x1 pend=0 | true | 0 | 10, true, 10 | 10 |  |
| 20 | hidden/hidden/hidden | 5001 | 0 | true | 8 | shared x1 pend=0 | true | 0 | 10, true, 10 | 10 |  |

