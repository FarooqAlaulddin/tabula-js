import { createTabula } from '../../packages/tabula/src/index'
import { bootFromSearch, createAgent } from './agent'
const agent = createAgent((options) => createTabula(options))
;(window as any).__agent = agent
bootFromSearch(agent, location.search)
;(window as any).__ready = true
