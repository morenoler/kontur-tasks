import { decodeWork } from '../../../packages/adapters/src/portfolio-work.js'
import type { WorkFile, WorkImport } from '../../../packages/contracts/src/portfolio-work.js'
import { previewWork } from '../../../packages/domain/src/portfolio-work.js'
import { authorizeWork, inspectWork } from '../../../packages/domain/src/portfolio-work-access.js'
import type { Routes, TenantContext } from './http.js'

export function registerPortfolioWork(routes: Routes) {
  const allowed = ({ tx, actor, body }: TenantContext) =>
    authorizeWork(tx, actor, (body as WorkFile).project_id)
  routes.tenant(
    'portfolio.inspectWork',
    ({ tx, actor, body }) => {
      const input = body as WorkFile
      return inspectWork(tx, actor, input.project_id, decodeWork(input))
    },
    allowed,
  )
  routes.tenant(
    'portfolio.previewWork',
    ({ tx, actor, secret, body }) => {
      const input = body as WorkImport
      return previewWork(tx, actor, secret, input, decodeWork(input))
    },
    allowed,
  )
}
