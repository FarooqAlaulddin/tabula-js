import fs from 'node:fs'
const g = (n, e) => { try { return JSON.parse(fs.readFileSync(`out/${n}-${e}.json`)) } catch { return null } }
for (const e of ['chromium', 'chrome', 'firefox', 'webkit']) {
	const d1 = g('exp1', e); if (!d1) continue
	console.log('\n### EXP1', e, d1.version, d1.error ? 'ERR ' + d1.error.slice(0, 200) : '')
	if (d1.noFreeze) for (const m of ['exclusive', 'shared']) { const r = d1.noFreeze[m]; console.log(m, 'phantomRunsAnyNonB', r.phantomRunsAnyNonB, 'phantomRunsExclNonB', r.phantomRunsExclusiveNonB, 'states', r.phantomStatesTotal, 'polls', r.pollsMinMax, 'maxgap', r.maxPollGap, 'free', r.freeDtMs, 'never', r.neverFree, '\n  ex:', r.stateExamples[0].join(' | ')) }
	for (const f of d1.freeze || []) console.log('FREEZE', f.mode, 'W' + (f.freezeIdx + 1), 'grantsDt', f.grantsDtMs.join('/'), 'unfreezeDt', f.unfreezeDt, 'freeDt', f.freeDtMs, 'states:', f.states.map((s) => `${s.dt}:${s.held}:p${s.pending}`).join(' '))
	for (const f of d1.bfcache || []) console.log('BF', JSON.stringify(f))
	const d2 = g('exp2', e); if (d2) console.log('EXP2', e, d2.version, JSON.stringify(Object.fromEntries(Object.entries(d2.out || {}).map(([k, v]) => [k, `${v.stale}/${v.runs} stale, ${v.timeouts} timeouts, free after ${v.staleFreeAfterSetTimeout0Polls}`]))))
	const d3 = g('exp3', e); if (d3?.rows) for (const r of d3.rows) console.log('EXP3', e, r.variant, 'frz', r.frozenPage2, r.death, 'held/pend', r.held, r.pending, 'q p50/p95/max', r.queryP50, r.queryP95, r.queryMax, 'heap', r.heapBefore, r.heapAfter, 'setupMs', r.setupMs, 'known', r.knownCount + '/' + r.survivors, 'dt min/med/max', r.knownDtMin, r.knownDtMedian, r.knownDtMax, 'via', JSON.stringify(r.via), 'frozenKnown', r.frozenKnownDt, 'preUnfreeze', r.preUnfreezeKnown, 'unfreezeDt', r.unfreezeDt, 'unknown', r.unknown.join(','), 'crashEv', r.crashEvents, r.unfreezeErr || '')
	else if (d3) console.log('EXP3 ERR', d3.error?.slice(0, 300))
}
