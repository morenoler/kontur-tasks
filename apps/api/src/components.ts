import type { CreateComponent, EditComponent } from '../../../packages/contracts/src/components.js'
import { components, requireComponentAdmin, writeComponent } from '../../../packages/domain/src/components.js'
import { requireProject } from '../../../packages/domain/src/permissions.js'
import type { Routes } from './http.js'

export function registerComponents(routes: Routes) {
  routes.tenant('component.list', ({ tx, actor, params, secret, query }) =>
    components(tx, actor, secret, params.id!, query as { limit?: number; cursor?: string }),
  )
  routes.tenant(
    'component.create',
    ({ tx, actor, params, body }) =>
      writeComponent(tx, actor, params.id!, { create: body as CreateComponent }),
    ({ tx, actor, params }) => requireProject(tx, actor, params.id!, 'project.configure'),
  )
  routes.tenant(
    'component.edit',
    ({ tx, actor, params, body, version }) =>
      writeComponent(tx, actor, params.id!, { edit: body as EditComponent }, version),
    ({ tx, actor, params }) => requireComponentAdmin(tx, actor, params.id!),
  )
}
