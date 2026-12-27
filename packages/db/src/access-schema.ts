import type { ColumnType, Generated } from 'kysely'
import type { ProjectRole } from '../../contracts/src/types.js'
import type { ProjectAction, RoleBinding } from '../../contracts/src/policy.js'
import type {} from './index.js'

export type AccessRow = {
  id: Generated<string>
  tenant_id: string
  version: ColumnType<string, string | undefined, string>
  created_at: Generated<Date>
  updated_at: Generated<Date>
}
type RecordWithName = AccessRow & {
  name: string
  active: Generated<boolean>
}

declare module './index.js' {
  interface DB {
    permission_schemes: AccessRow & { project_id: string; author_id: string }
    project_roles: AccessRow & { project_id: string; code: RoleBinding['role'] }
    role_bindings: AccessRow & {
      project_id: string
      permission_scheme_id: string
      position: number
      role: RoleBinding['role']
      user_id: string | null
      group_id: string | null
    }
    grants: AccessRow & {
      permission_scheme_id: string
      position: number
      role: ProjectRole | null
      user_id: string | null
      group_id: string | null
      action: ProjectAction
      effect: 'ALLOW' | 'DENY'
    }
    project_access: {
      tenant_id: string
      project_id: string
      user_id: string
      role: ProjectRole
      roles: ProjectRole[]
      direct_role: ProjectRole | null
      delegated: boolean
      allows: ProjectAction[]
      denies: ProjectAction[]
    }
    groups: RecordWithName
    group_members: AccessRow & { group_id: string; user_id: string }
    security_levels: RecordWithName & { project_id: string }
    security_level_members: AccessRow & {
      level_id: string
      user_id: string | null
      group_id: string | null
      role: ProjectRole | null
    }
  }
}
