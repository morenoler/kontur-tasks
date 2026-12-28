import { integrationVault } from '../../../packages/adapters/src/integration-security.js'
import type { NotesInput, ReleaseTemplateInput } from '../../../packages/contracts/src/development.js'
import { asMember } from '../../../packages/domain/src/context.js'
import { requireFeature } from '../../../packages/domain/src/features.js'
import { Problem } from '../../../packages/domain/src/errors.js'
import { runCommand } from '../../../packages/domain/src/commands.js'
import {
  createTemplate,
  listTemplates,
  prepareNotes,
  readPreview,
} from '../../../packages/domain/src/release-notes.js'
import { readRelease } from '../../../packages/domain/src/release-read.js'
import { requireProject } from '../../../packages/domain/src/permissions.js'
import { asResult, requireSession } from './http.js'
import type { DevInput, DeliveryQuery } from '../../../packages/contracts/src/development.js'
import type { IntegrationQuery } from '../../../packages/domain/src/integrations.js'
import { authorizeDevelopment, ingestDevelopment } from '../../../packages/domain/src/development.js'
import { listDevelopment, measureDelivery } from '../../../packages/domain/src/development-read.js'
import type { Routes } from './http.js'

export function registerDevelopment(routes: Routes) {
  routes.tenant(
    'dev.ingest',
    ({ tx, actor, params, body }) => ingestDevelopment(tx, actor, params.id!, body as DevInput),
    ({ tx, actor, params, body }) => authorizeDevelopment(tx, actor, params.id!, body as DevInput),
  )
  routes.tenant('dev.objects', ({ tx, actor, params, secret, query }) =>
    listDevelopment(tx, actor, secret, params.id!, query as IntegrationQuery),
  )
  routes.tenant('dev.metrics', ({ tx, actor, params, query }) =>
    measureDelivery(tx, actor, params.id!, query as DeliveryQuery),
  )

  const { db, config } = routes.services
  const vault = integrationVault(config)
  routes.tenant('releaseTemplate.list', ({ tx, actor, params, query, secret }) =>
    listTemplates(tx, actor, secret, params.id!, query as IntegrationQuery),
  )
  routes.tenant(
    'releaseTemplate.create',
    ({ tx, actor, params, body }) => createTemplate(tx, actor, params.id!, body as ReleaseTemplateInput),
    ({ tx, actor, params }) => requireProject(tx, actor, params.id!, 'release.manage'),
  )
  routes.tenant('releaseNotes.preview', ({ tx, actor, params }) =>
    readPreview(tx, actor, vault, params.id!, params.preview_id!),
  )
  routes.add('releaseNotes.create', async (ctx, op) => {
    const { user_id } = requireSession(ctx)
    const tenant_id = ctx.params.tenant_id!,
      id = ctx.params.id!,
      options = ctx.body as NotesInput
    return asMember(db, { tenant_id, user_id, trace_id: ctx.req.id }, async (tx, actor) => {
      if (actor.role === 'customer') throw new Problem('FORBIDDEN')
      if (options.destination || options.confirmed_preview_id) await requireFeature(tx, actor, 'INTEGRATIONS')
      await readRelease(tx, actor, id, !!options.destination)
      const response = await runCommand(
        tx,
        {
          tenant_id,
          subject_id: user_id,
          method: op.method,
          path: ctx.req.url.split('?')[0]!,
          key: ctx.key!,
          body: options,
          access_revision: actor.access_revision,
        },
        async () => asResult(op, await prepareNotes(tx, actor, vault, id, options)),
      )
      // Replay returns the same delivery id with its current status and link.
      if (options.confirmed_preview_id)
        return asResult(op, await readPreview(tx, actor, vault, id, options.confirmed_preview_id))
      return response
    })
  })
}
