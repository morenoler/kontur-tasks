import { z } from 'zod'
import { errorCase, exampleId as uid, id, tenant, version, type Operation } from './base.js'
import { accessSubject } from './access.js'

// Only actions in this catalog can be delegated in a project. Organization
// settings and bulk.use have an independent authority.
export const projectActions = [
  'project.view',
  'project.configure',
  'issue.create',
  'issue.edit',
  'issue.assign',
  'issue.assignable',
  'issue.report_as',
  'issue.transition',
  'issue.resolve',
  'issue.close',
  'issue.link',
  'issue.move',
  'issue.archive',
  'issue.delete',
  'issue.set_security',
  'comment.shared',
  'comment.internal',
  'comment.moderate',
  'file.add',
  'file.moderate',
  'worklog.own',
  'worklog.any',
  'board.manage',
  'board.rank',
  'sprint.manage',
  'release.manage',
  'data.export',
  'automation.manage',
  'audit.read',
  'plan.manage',
  'asset.write',
  'incident.respond',
] as const
export const delegatedRoles = ['project_admin', 'member', 'viewer'] as const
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

const path = tenant + '/projects/{id}/permission-scheme'
const body = {
  bindings: [{ role: 'member', subject: { group_id: uid } }],
  grants: [{ action: 'issue.delete', effect: 'DENY', subject: { role: 'member' } }],
}
const sample = { ...body, project_id: uid, version: 2 }
export const policyOperations: Operation[] = [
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
