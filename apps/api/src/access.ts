import type { PolicyInput, OrganizationGrant } from '../../../packages/contracts/src/policy.js'
import {
  organizationPermissions,
  getOrganizationPolicy,
  publishOrganizationPolicy,
} from '../../../packages/domain/src/organization-policy.js'
import { getPolicy, publishPolicy } from '../../../packages/domain/src/policy.js'
import type { z } from 'zod'
import type { groupPatch, levelPatch, PageQuery } from '../../../packages/contracts/src/access.js'
import {
  accessOptions,
  getGroup,
  getLevel,
  listGroups,
  listLevels,
  saveGroup,
  saveLevel,
} from '../../../packages/domain/src/access.js'
import { requireProject } from '../../../packages/domain/src/permissions.js'
import type { Routes } from './http.js'

export function registerAccess(routes: Routes) {
  routes.tenant('authority.effective', ({ tx, actor }) => organizationPermissions(tx, actor))
  routes.tenant('authority.get', ({ tx, actor, query }) =>
    getOrganizationPolicy(tx, actor, (query as { version?: number }).version),
  )
  routes.tenant('authority.publish', ({ tx, actor, version, body }) =>
    publishOrganizationPolicy(tx, actor, version!, body as { grants: OrganizationGrant[] }),
  )
  routes.tenant('permission.get', ({ tx, actor, params, query }) =>
    getPolicy(tx, actor, params.id!, (query as { version?: number }).version),
  )
  routes.tenant(
    'permission.publish',
    ({ tx, actor, params, version, body }) =>
      publishPolicy(tx, actor, params.id!, version!, body as PolicyInput),
    ({ tx, actor, params }) => requireProject(tx, actor, params.id!, 'project.configure'),
  )
  routes.tenant('group.list', ({ tx, actor, secret, query }) =>
    listGroups(tx, actor, secret, query as PageQuery),
  )
  routes.tenant('group.get', ({ tx, actor, params }) => getGroup(tx, actor, params.id!))
  routes.tenant('group.create', ({ tx, actor, body }) =>
    saveGroup(tx, actor, body as z.infer<typeof groupPatch>),
  )
  routes.tenant('group.edit', ({ tx, actor, params, body, version }) =>
    saveGroup(tx, actor, body as z.infer<typeof groupPatch>, { id: params.id!, version: version! }),
  )
  routes.tenant('project.groups', ({ tx, actor, secret, params, query }) =>
    accessOptions(tx, actor, secret, query as PageQuery, params.id!, 'groups'),
  )
  routes.tenant('project.availableLevels', ({ tx, actor, secret, params, query }) =>
    accessOptions(tx, actor, secret, query as PageQuery, params.id!, 'levels'),
  )
  routes.tenant('security.list', ({ tx, actor, secret, params, query }) =>
    listLevels(tx, actor, secret, query as PageQuery, params.id!),
  )
  routes.tenant('security.get', ({ tx, actor, params }) => getLevel(tx, actor, params.id!))
  routes.tenant(
    'security.create',
    ({ tx, actor, params, body }) => saveLevel(tx, actor, params.id!, body as z.infer<typeof levelPatch>),
    ({ tx, actor, params }) => requireProject(tx, actor, params.id!, 'project.configure'),
  )
  routes.tenant(
    'security.edit',
    ({ tx, actor, params, body, version }) =>
      saveLevel(tx, actor, { id: params.id!, version: version! }, body as z.infer<typeof levelPatch>),
    ({ tx, actor, params }) => getLevel(tx, actor, params.id!),
  )
}
