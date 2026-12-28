import type {
  QueueInput,
  QueueQuery,
  QueueRequestQuery,
  SlaInput,
} from '../../../packages/contracts/src/service-queues.js'
import { requireServiceAdmin } from '../../../packages/domain/src/service-access.js'
import {
  listQueues,
  queueAdmin,
  saveQueue,
  deleteQueue,
  listQueueRequests,
} from '../../../packages/domain/src/service-queues.js'
import { getSlaSettings, updateSlaSettings } from '../../../packages/domain/src/sla-policy.js'
import { serviceSla } from '../../../packages/domain/src/service-sla.js'
import type { Routes, TenantContext } from './http.js'

const project = (source: unknown) => (source as { project_id: string }).project_id
const admin = ({ tx, actor, body }: TenantContext) => requireServiceAdmin(tx, actor, project(body))
export function registerQueues(routes: Routes) {
  routes.tenant('service.queues', ({ tx, actor, secret, query }) =>
    listQueues(tx, actor, secret, query as QueueQuery),
  )
  routes.tenant(
    'service.createQueue',
    ({ tx, actor, body }) => saveQueue(tx, actor, body as QueueInput),
    admin,
  )
  routes.tenant(
    'service.updateQueue',
    ({ tx, actor, params, body, version }) => saveQueue(tx, actor, body as QueueInput, params.id!, version),
    ({ tx, actor, params }) => queueAdmin(tx, actor, params.id!),
  )
  routes.tenant(
    'service.deleteQueue',
    ({ tx, actor, params, version }) => deleteQueue(tx, actor, params.id!, version),
    ({ tx, actor, params }) => queueAdmin(tx, actor, params.id!, true),
  )
  routes.tenant('service.queueRequests', ({ tx, actor, secret, params, query }) =>
    listQueueRequests(tx, actor, secret, params.id!, query as QueueRequestQuery),
  )
  routes.tenant('service.sla', ({ tx, actor, params }) => serviceSla(tx, actor, params.id!))
  routes.tenant('service.slaSettings', ({ tx, actor, query }) => getSlaSettings(tx, actor, project(query)))
  routes.tenant(
    'service.updateSla',
    ({ tx, actor, body, version }) => updateSlaSettings(tx, actor, body as SlaInput, version!),
    admin,
  )
}
