import type { NewWorklog, ChangeWorklog, RemoveWorklog } from '../../../packages/contracts/src/worklogs.js'
import { requireIssue } from '../../../packages/domain/src/permissions.js'
import {
  authorizeWorklog,
  createWorklog,
  listWorklogs,
  modifyWorklog,
} from '../../../packages/domain/src/worklogs.js'
import type { Routes, TenantContext } from './http.js'

export function registerWorklogs(routes: Routes) {
  const editor = ({ tx, actor, params }: TenantContext) => authorizeWorklog(tx, actor, params.id!)
  routes.tenant('worklog.list', ({ tx, actor, params, query, secret }) =>
    listWorklogs(tx, actor, secret, params.id!, query as { limit?: number; cursor?: string }),
  )
  routes.tenant(
    'worklog.create',
    ({ tx, actor, params, body, version }) =>
      createWorklog(tx, actor, params.id!, body as NewWorklog, version),
    ({ tx, actor, params }) => requireIssue(tx, actor, params.id!, 'worklog.own'),
  )
  routes.tenant(
    'worklog.edit',
    ({ tx, actor, params, body, version }) =>
      modifyWorklog(tx, actor, params.id!, { edit: body as ChangeWorklog }, version),
    editor,
  )
  routes.tenant(
    'worklog.remove',
    ({ tx, actor, params, query, version }) =>
      modifyWorklog(tx, actor, params.id!, { remove: query as RemoveWorklog }, version),
    editor,
  )
}
