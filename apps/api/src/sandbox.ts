import type { SandboxInput } from '../../../packages/contracts/src/sandbox.js'
import { operationFeature, sandboxBlocked } from '../../../packages/contracts/src/feature-options.js'
import { Problem } from '../../../packages/domain/src/errors.js'
import { configurationAccess, sandboxOptions } from '../../../packages/domain/src/sandbox-model.js'
import {
  exportConfiguration,
  previewTransfer,
  publishTransfer,
  transferAccess,
} from '../../../packages/domain/src/sandbox.js'
import type { Routes, TenantContext } from './http.js'

const projectId = (body: unknown) => (body as { project_id: string }).project_id
const access = ({ tx, actor, body }: TenantContext) => configurationAccess(tx, actor, projectId(body))
export function registerSandbox(routes: Routes) {
  const { config } = routes.services
  const runtime = { sandbox: config.sandbox, channel: config.RELEASE_CHANNEL }
  const origin = new URL(config.WEB_ORIGIN)
  const strictHost = config.NODE_ENV !== 'test' || origin.hostname === config.RELEASE_CHANNEL + '.localhost'
  // Устанавливается до прочих маршрутов, включая обработчик сырого тела
  // вебхука. Административная выгрузка не отключает изоляцию экземпляра.
  if (config.sandbox)
    routes.router.addHook('onRequest', async (req) => {
      if (strictHost && !req.url.startsWith('/health/') && req.headers.host?.toLowerCase() !== origin.host)
        throw new Problem('FORBIDDEN')
      const op = req.routeOptions.config.operationId
      const feature = op && operationFeature(op)
      if ((feature && sandboxBlocked.has(feature)) || (op && req.headers.authorization))
        throw new Problem('FEATURE_DISABLED')
    })
  routes.tenant('sandbox.options', ({ tx, actor, query }) =>
    sandboxOptions(tx, actor, projectId(query), runtime),
  )
  routes.tenant(
    'sandbox.export',
    ({ tx, actor, body }) => exportConfiguration(tx, actor, projectId(body), runtime),
    access,
  )
  routes.tenant(
    'sandbox.preview',
    ({ tx, actor, body }) => previewTransfer(tx, actor, body as SandboxInput, runtime),
    access,
  )
  routes.tenant(
    'sandbox.publish',
    ({ tx, actor, params, version, body }) =>
      publishTransfer(tx, actor, params.id!, version, (body as { confirm: boolean }).confirm, runtime),
    ({ tx, actor, params }) => transferAccess(tx, actor, params.id!),
  )
}
