import type { CreateDraft, EditDraft } from '../../../packages/contracts/src/workflows.js'
import { getScheme, requireDraft, schemeScope } from '../../../packages/domain/src/workflow-model.js'
import {
  beginDraft,
  checkDraft,
  editGraph,
  publishDraft,
} from '../../../packages/domain/src/workflow-drafts.js'
import type { Routes, TenantContext } from './http.js'

export function registerWorkflows(routes: Routes) {
  const author = ({ tx, actor, params }: TenantContext) => requireDraft(tx, actor, params.id!)
  routes.tenant('scheme.get', ({ tx, actor, params, query }) =>
    getScheme(tx, actor, params.id!, (query as { project_id?: string }).project_id),
  )
  routes.tenant(
    'workflowDraft.create',
    ({ tx, actor, params, body }) => beginDraft(tx, actor, params.id!, body as CreateDraft),
    ({ tx, actor, params, body }) => schemeScope(tx, actor, params.id!, (body as CreateDraft).project_id),
  )
  routes.tenant('workflowDraft.get', author)
  routes.tenant(
    'workflowDraft.edit',
    ({ tx, actor, params, version, body }) => editGraph(tx, actor, params.id!, version!, body as EditDraft),
    author,
  )
  routes.tenant(
    'workflowDraft.discard',
    ({ tx, actor, params, version }) => editGraph(tx, actor, params.id!, version!, null),
    author,
  )
  routes.tenant(
    'workflowDraft.validate',
    async ({ tx, actor, params }) => (await checkDraft(tx, actor, params.id!)).report,
  )
  routes.tenant(
    'workflowDraft.publish',
    ({ tx, actor, params, version, body }) =>
      publishDraft(tx, actor, params.id!, version!, (body as { background?: boolean }).background),
    author,
  )
}
