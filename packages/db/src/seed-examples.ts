import type { Config } from '../../adapters/src/config.js'
import type { Db } from './index.js'
import { preparePortfolio } from './sample-portfolio.js'
import { prepareService } from './sample-service.js'
import { prepareSprint } from './sample-sprint.js'
import { type Example, seedWorkspace } from './sample-workspace.js'

const prepare = { sprint: prepareSprint, service: prepareService, portfolio: preparePortfolio } as const

export function seedExample(db: Db, config: Config, name: Example, password?: string) {
  return seedWorkspace(db, config, name, prepare[name], password)
}
