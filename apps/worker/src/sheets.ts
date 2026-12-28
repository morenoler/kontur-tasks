import { adapters } from '../../../packages/adapters/src/provider-adapters.js'
import { withTenant, type Db } from '../../../packages/db/src/index.js'
import { integrationVault } from '../../../packages/adapters/src/integration-security.js'
import type { Config } from '../../../packages/adapters/src/config.js'
import { updateValues } from '../../../packages/adapters/src/sheets.js'
import { sheetSent } from '../../../packages/domain/src/sheets.js'
import { DeliveryError, type DeliveryHandler } from './delivery.js'

export function sheetHandler(db: Db, config: Config, write = updateValues()): DeliveryHandler {
  const vault = integrationVault(config)
  return {
    kind: 'external',
    deduplicates: true,
    async run({ event, signal }) {
      const request = await withTenant(db, event.tenant_id, (tx) =>
        adapters.SHEETS.validate(tx, vault, event),
      )
      if (!request) return
      if (signal.aborted) throw new DeliveryError('NOT_SENT')
      const status = await adapters.SHEETS.execute(write, request, signal)
      if (status >= 200 && status < 300) await withTenant(db, event.tenant_id, (tx) => sheetSent(tx, event))
      return { status }
    },
  }
}
