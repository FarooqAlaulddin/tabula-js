import { createTabula } from '../../packages/tabula/src/index'
import { createAgent } from './agent'
;(window as any).__agent = createAgent((options) => createTabula(options))
;(window as any).__ready = true
