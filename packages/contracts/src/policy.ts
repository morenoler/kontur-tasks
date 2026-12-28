import { z } from 'zod'
import { errorCase, exampleId as uid, id, tenant, version, type Operation } from './base.js'
import { accessSubject } from './access.js'

import { delegatedRoles, projectActions } from './project-actions.js'
export { delegatedRoles, projectActions }
export const namedSubject = z.union([z.strictObject({ user_id: id }), z.strictObject({ group_id: id })])
const binding = z.strictObject({ role: z.enum(delegatedRoles), subject: namedSubject })
export const effect = z.enum(['ALLOW', 'DENY'])
const grant = z.strictObject({ action: z.enum(projectActions), effect, subject: accessSubject })
export const policyInput = z.strictObject({
  bindings: z.array(binding).max(2000),
  grants: z.array(grant).max(2000),
})
const scheme = policyInput.extend({ project_id: id, version })
const query = z.strictObject({ version: z.coerce.number().int().positive().safe().optional() })
export type PermissionScheme = z.infer<typeof scheme>
export type PolicyInput = z.infer<typeof policyInput>
export type ProjectAction = (typeof projectActions)[number]
export type PolicyGrant = z.infer<typeof grant>
export type RoleBinding = z.infer<typeof binding>
export type NamedSubject = z.infer<typeof namedSubject>
export const organizationAction = z.enum(['project.create', 'bulk.use', 'goal.manage'])
const globalGrant = z.strictObject({ subject: namedSubject, action: organizationAction, effect })
export const organizationInput = z.strictObject({ grants: z.array(globalGrant).max(2000) })
const organizationPolicy = organizationInput.extend({ version })
export type OrganizationPolicy = z.infer<typeof organizationPolicy>
export type OrganizationGrant = z.infer<typeof globalGrant>
export type OrganizationAction = z.infer<typeof organizationAction>
const orgSample = { grants: [{ subject: { user_id: uid }, action: 'bulk.use', effect: 'ALLOW' }] }

const path = tenant + '/projects/{id}/permission-scheme'
const body = {
  bindings: [{ role: 'member', subject: { group_id: uid } }],
  grants: [{ action: 'issue.delete', effect: 'DENY', subject: { role: 'member' } }],
}
const sample = { ...body, project_id: uid, version: 2 }
export const policyOperations: Operation[] = [
  {
    id: 'authority.effective',
    method: 'GET',
    scope: 'organization',
    path: tenant + '/organization/permissions',
    summary: 'Получить свои права на уровне организации',
    response: z.strictObject({ permissions: z.array(organizationAction) }),
    examples: [{ result: { permissions: ['project.create'] } }, { result: { permissions: [] } }],
  },
  {
    id: 'authority.get',
    method: 'GET',
    scope: 'administrator',
    path: tenant + '/organization/grants',
    query,
    summary: 'Получить назначения прав организации',
    response: organizationPolicy,
    examples: [{ result: { version: 2, ...orgSample } }, errorCase(403, 'FORBIDDEN')],
  },
  {
    id: 'authority.publish',
    method: 'PUT',
    scope: 'administrator',
    path: tenant + '/organization/grants',
    match: true,
    summary: 'Выдать или отозвать права на уровне организации',
    request: organizationInput,
    response: organizationPolicy,
    examples: [{ body: orgSample, result: { version: 2, ...orgSample } }, errorCase(412, 'STALE_VERSION')],
  },
  {
    id: 'permission.get',
    method: 'GET',
    scope: 'project',
    path,
    query,
    response: scheme,
    summary: 'Прочитать действующую или прежнюю схему разрешений',
    examples: [{ result: sample }, errorCase(403, 'FORBIDDEN')],
  },
  {
    id: 'permission.publish',
    method: 'PUT',
    scope: 'project',
    path,
    request: policyInput,
    response: scheme,
    match: true,
    summary: 'Опубликовать новую ревизию разрешений и проектных ролей',
    examples: [{ body, result: sample }, errorCase(412, 'STALE_VERSION')],
  },
]
