import type { z } from 'zod'
import type * as schemas from '../../../packages/contracts/src/projects.js'
import type { pageQuery } from '../../../packages/contracts/src/base.js'
import { requireOrganizationAction } from '../../../packages/domain/src/organization-policy.js'
import { requireProject, effectivePermissions } from '../../../packages/domain/src/permissions.js'
import {
  listProjects,
  getProject,
  createProject,
  editProject,
  replaceMembers,
} from '../../../packages/domain/src/projects.js'
import { changeFavorite, rememberProject, requireSubject } from '../../../packages/domain/src/favorites.js'
import type { Routes, TenantContext } from './http.js'

export function registerProjects(routes: Routes) {
  const configure = ({ tx, actor, params }: TenantContext) =>
    requireProject(tx, actor, params.id!, 'project.configure')
  routes.tenant('project.list', ({ tx, actor, query, secret }) =>
    listProjects(tx, actor, secret, query as z.infer<typeof pageQuery>),
  )
  routes.tenant(
    'project.create',
    async ({ tx, actor, body }) => {
      const project = await createProject(tx, actor, body as z.infer<typeof schemas.newProject>)
      await rememberProject(tx, actor, project.id)
      return project
    },
    ({ tx, actor }) => requireOrganizationAction(tx, actor, 'project.create'),
  )
  routes.tenant('project.get', async ({ tx, actor, params }) => {
    const result = await getProject(tx, actor, params.id!)
    if (!result.archived_at) await rememberProject(tx, actor, result.id)
    return result
  })
  routes.tenant(
    'project.edit',
    ({ tx, actor, params, version, body }) =>
      editProject(tx, actor, params.id!, version!, body as z.infer<typeof schemas.projectPatch>),
    configure,
  )
  routes.tenant(
    'project.assignments',
    ({ tx, actor, params, version, body }) =>
      replaceMembers(tx, actor, params.id!, version!, body as z.infer<typeof schemas.assignments>),
    configure,
  )
  routes.tenant('project.permissions', ({ tx, actor, query }) =>
    effectivePermissions(tx, actor, query as z.infer<typeof schemas.permissionQuery>),
  )
  for (const action of ['add', 'remove'])
    routes.tenant(
      'favorites.' + action,
      ({ tx, actor, params }) => changeFavorite(tx, actor, params.kind!, params.id!, action === 'add'),
      ({ tx, actor, params }) => requireSubject(tx, actor, params.kind!, params.id!),
    )
}
