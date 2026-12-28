import type { ColumnType, Generated } from 'kysely'
type RecordBase = {
  id: Generated<string>
  tenant_id: string
  version: ColumnType<string, string | number | undefined, string | number>
  created_at: Generated<Date>
}
type DirectoryRecord = RecordBase & {
  external_id: string | null
  deleted_at: Generated<Date | null>
  updated_at: Generated<Date>
}
declare module './index.js' {
  interface DB {
    oidc_attempts: RecordBase & {
      state_digest: string
      browser_digest: string
      issuer: string
      client_id: string
      user_id: string | null
      session_id: string | null
      expires_at: Generated<Date>
    }
    oidc_links: RecordBase & {
      user_id: string
      issuer: string
      subject: string
    }
    directory_tokens: RecordBase & {
      owner_id: string
      name: string
      digest: string
      scopes: string[]
      expires_at: Date
      revoked_at: Generated<Date | null>
    }
    scim_users: DirectoryRecord & { user_id: string }
    scim_groups: DirectoryRecord & { group_id: string }
  }
}
