import type { Routes, TenantContext } from './http.js'
import type { CsvExport } from '../../../packages/contracts/src/jobs.js'
import { createExport, authorizeExport, downloadExport } from '../../../packages/domain/src/exports.js'
import type { PageQuery } from '../../../packages/contracts/src/access.js'
import { getJob, controlJob, listJobs } from '../../../packages/domain/src/job-store.js'

export function registerJobs(routes: Routes) {
  routes.tenant(
    'export.create',
    ({ tx, actor, body }) => createExport(tx, actor, body as CsvExport),
    ({ tx, actor }) => authorizeExport(tx, actor),
  )
  routes.tenant('job.result', async ({ tx, actor, params, reply }) => {
    const data = await downloadExport(tx, actor, params.id!)
    reply
      .type('text/csv; charset=utf-8')
      .header('Cache-Control', 'private, no-store')
      .header('Content-Disposition', 'attachment; filename="issues-' + params.id + '.csv"')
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
