import type { ImportedFile } from '../../../packages/contracts/src/source-import.js'
import type { BatchInput } from '../../../packages/contracts/src/batches.js'
import { authorizeBatch, getBatch, executeBatch } from '../../../packages/domain/src/batch-store.js'
import { previewBatch, batchOptions } from '../../../packages/domain/src/batch-preview.js'
import type { Routes, TenantContext } from './http.js'
import { adapters } from '../../../packages/adapters/src/provider-adapters.js'
import type { ImportCsv } from '../../../packages/contracts/src/batches.js'
import type { CsvExport } from '../../../packages/contracts/src/jobs.js'
import type { PageQuery } from '../../../packages/contracts/src/access.js'
import { getJob, controlJob, listJobs } from '../../../packages/domain/src/job-store.js'

export function registerJobs(routes: Routes) {
  const bulk = ({ tx, actor }: TenantContext) => authorizeBatch(tx, actor)
  routes.tenant(
    'import.preview',
    ({ tx, actor, secret, body }) =>
      adapters.FILES.validate(tx, actor, secret, body as ImportCsv | ImportedFile),
    bulk,
  )
  routes.tenant(
    'batch.options',
    ({ tx, actor, body }) => batchOptions(tx, actor, body as BatchInput['selection']),
    bulk,
  )
  routes.tenant(
    'batch.preview',
    ({ tx, actor, secret, body }) => previewBatch(tx, actor, secret, body as BatchInput),
    bulk,
  )
  routes.tenant(
    'batch.get',
    ({ tx, actor, secret, params, query }) => getBatch(tx, actor, secret, params.id!, query as PageQuery),
    bulk,
  )
  routes.tenant(
    'batch.execute',
    ({ tx, actor, params, version }) => executeBatch(tx, actor, params.id!, version),
    bulk,
  )
  routes.tenant(
    'export.create',
    ({ tx, actor, body }) => adapters.FILES.execute(tx, actor, body as CsvExport),
    ({ tx, actor }) => adapters.FILES.authorize(tx, actor),
  )
  for (const name of ['job.result', 'export.file'])
    routes.tenant(name, async ({ tx, actor, params, reply }) => {
      const { data, type, extension, prefix } = await adapters.FILES.pull_page(
        tx,
        actor,
        params.id!,
        name === 'export.file',
      )
      reply
        .type(type)
        .header('Cache-Control', 'private, no-store')
        .header(
          'Content-Disposition',
          'attachment; filename="' + prefix + '-' + params.id + '.' + extension + '"',
        )
      return data
    })
  const read = ({ tx, actor, params }: TenantContext) => getJob(tx, actor, params.id!)
  routes.tenant('job.get', read)
  routes.tenant('job.list', ({ tx, actor, secret, query }) => listJobs(tx, actor, secret, query as PageQuery))
  for (const action of ['retry', 'cancel'])
    routes.tenant(
      'job.' + action,
      ({ tx, actor, params, version }) => controlJob(tx, actor, params.id!, version!, action === 'retry'),
      read,
    )
}
