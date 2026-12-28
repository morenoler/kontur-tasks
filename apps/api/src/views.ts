import type { ViewCreate, ViewEdit, ViewKind, ViewQuery } from '../../../packages/contracts/src/views.js'
import type { PageQuery } from '../../../packages/contracts/src/access.js'
import { listViews, getView, createView, editView, deleteView } from '../../../packages/domain/src/views.js'
import { projectItems, viewItems } from '../../../packages/domain/src/view-items.js'
import { requireProject } from '../../../packages/domain/src/permissions.js'
import type { Routes, TenantContext } from './http.js'

export function registerViews(routes: Routes) {
  const readable = ({ tx, actor, params }: TenantContext) => getView(tx, actor, params.id!)
  routes.tenant('view.list', ({ tx, actor, secret, params, query }) =>
    listViews(tx, actor, secret, params.id!, query as PageQuery),
  )
  routes.tenant('view.get', readable)
  routes.tenant(
    'view.create',
    ({ tx, actor, body }) => createView(tx, actor, body as ViewCreate),
    ({ tx, actor, body }) => requireProject(tx, actor, (body as ViewCreate).project_id),
  )
  routes.tenant(
    'view.edit',
    ({ tx, actor, params, version, body }) => editView(tx, actor, params.id!, body as ViewEdit, version),
    readable,
  )
  routes.tenant('view.delete', ({ tx, actor, params, version }) => deleteView(tx, actor, params.id!, version))
  routes.tenant('view.items', ({ tx, actor, secret, params, query }) =>
    viewItems(tx, actor, secret, params.id!, query as ViewQuery),
  )
  routes.tenant('view.project', ({ tx, actor, secret, params, query }) =>
    projectItems(tx, actor, secret, params.id!, query as ViewQuery & { kind: ViewKind }),
  )
}
