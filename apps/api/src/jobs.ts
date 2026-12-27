import type { Routes, TenantContext } from './http.js'
import type { PageQuery } from '../../../packages/contracts/src/access.js'
import { getJob, controlJob, listJobs } from '../../../packages/domain/src/job-store.js'

export function registerJobs(routes: Routes) {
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
