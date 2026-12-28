import { sheetState, sheetPreview, confirmSheet } from '../../../packages/domain/src/sheets.js'
import { integrationVault } from '../../../packages/adapters/src/integration-security.js'
import type { SheetTarget } from '../../../packages/contracts/src/sheets.js'
import { authorizeExport, exportGrid } from '../../../packages/domain/src/exports.js'
import type { Routes } from './http.js'

export function registerSheets(routes: Routes) {
  const vault = integrationVault(routes.services.config)
  routes.tenant(
    'sheets.preview',
    ({ tx, actor, params, body }) => sheetPreview(tx, actor, vault, params.id!, body as SheetTarget),
    async ({ tx, actor, params }) => {
      await exportGrid(tx, actor, params.id!)
    },
  )
  routes.tenant(
    'sheets.confirm',
    ({ tx, actor, params, version }) => confirmSheet(tx, actor, vault, params.id!, version),
    ({ tx, actor }) => authorizeExport(tx, actor),
  )
  routes.tenant('sheets.get', ({ tx, actor, params }) => sheetState(tx, actor, params.id!))
}
