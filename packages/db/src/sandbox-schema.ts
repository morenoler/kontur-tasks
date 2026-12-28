import type { Generated, ColumnType, Selectable } from 'kysely'
import type { SandboxInput } from '../../contracts/src/sandbox.js'
import type { DB } from './index.js'

declare module './index.js' {
  interface DB {
    sandbox_transfers: {
      id: Generated<string>
      tenant_id: string
      version: ColumnType<string, string | number | undefined, string | number>
      created_at: Generated<Date>
      updated_at: Generated<Date>
      expires_at: Generated<Date>
      author_id: string
      project_id: string
      project_version: string
      policy_version: string
      base_id: string
      input: SandboxInput
      valid: boolean
      published_at: Generated<Date | null>
    }
  }
}
export type SandboxTransfer = Selectable<DB['sandbox_transfers']>
