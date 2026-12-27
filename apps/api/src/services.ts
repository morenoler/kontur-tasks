import type { Db } from '../../../packages/db/src/index.js'
import type { Config } from '../../../packages/adapters/src/config.js'
import type { Telemetry } from '../../../packages/adapters/src/observability.js'

export type Services = { db: Db; config: Config; telemetry: Telemetry }
