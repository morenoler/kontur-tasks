import type { ColumnType, Generated, Selectable } from 'kysely'
import type { ChangeParameters, ChangeVoter, ChangeSummary } from '../../contracts/src/ops-changes.js'
import type { DB } from './index.js'

type RecordBase = {
  id: Generated<string>
  tenant_id: string
  version: ColumnType<string, string | number | undefined, string | number>
  created_at: Generated<Date>
  updated_at: Generated<Date>
}
declare module './index.js' {
  interface DB {
    change_windows: RecordBase &
      Pick<
        ChangeParameters,
        'service_id' | 'environment' | 'artifact_ref' | 'risk' | 'verification_plan' | 'rollback_plan'
      > & {
        issue_id: string
        project_id: string
        author_id: string
        round: Generated<number>
        state: Generated<ChangeSummary['state']>
        run_id: Generated<string | null>
        start_at: Date
        end_at: Date
        started_at: Generated<Date | null>
        finished_at: Generated<Date | null>
        result: Generated<string | null>
      }
    change_rounds: RecordBase & {
      change_id: string
      round: number
      parameters: ColumnType<Omit<ChangeParameters, 'approver_ids'>, string, never>
    }
    change_voters: RecordBase & {
      user_id: string
      change_id: string
      round: number
      decision: Generated<ChangeVoter['decision']>
      comment: Generated<string | null>
      voted_at: Generated<Date | null>
    }
  }
}
export type ChangeWindowRow = Selectable<DB['change_windows']>
