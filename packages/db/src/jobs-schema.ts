import type { Generated, ColumnType, Selectable } from 'kysely'
import type { Job } from '../../contracts/src/jobs.js'
import type { DB } from './index.js'

type Row = { id: Generated<string>; tenant_id: string }
declare module './index.js' {
  interface DB {
    export_items: Row & { job_id: string; issue_id: string; expected_version: string; position: string }
    jobs: Row & {
      version: ColumnType<string, string | undefined, string>
      created_at: Generated<Date>
      updated_at: Generated<Date>
      author_id: string
      access_revision: string
      correlation_id: string
      kind: Job['kind']
      state: Generated<Job['state']>
      phase: Generated<Job['phase']>
      progress: Generated<number>
      error_count: Generated<number>
      error_code: string | null
      parameters: Record<string, unknown>
      draft_id: string | null
      cursor_id: string | null
      result_expires_at: Date | null
    }
    job_projects: Row & { job_id: string; project_id: string }
    workflow_migration_items: Row & {
      job_id: string
      issue_id: string
      from_status_id: string
      to_status_id: string
      resolution_id: string | null
    }
  }
}
export type StoredJob = Selectable<DB['jobs']>
