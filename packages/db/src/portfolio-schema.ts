import type { ColumnType, Generated, Selectable } from 'kysely'
import type { DB } from './index.js'
import type { ScheduledEpic, ProgramInput, TeamAnswer } from '../../contracts/src/portfolio-model.js'

type Entity = {
  id: Generated<string>
  tenant_id: string
  version: ColumnType<string, string | number | undefined, string | number>
  created_at: Generated<Date>
  updated_at: Generated<Date>
}
type Period = {
  scenario_id: string
  scenario_version: ColumnType<string, string | number, string | number>
  start_date: string
  end_date: string
}
type Items = ColumnType<ScheduledEpic[], string, string>
type Response = TeamAnswer['decision']
declare module './index.js' {
  interface DB {
    portfolio_programs: Entity & ProgramInput
    program_increments: Entity &
      Period & {
        name: string
        program_id: string
        epic_ids: string[]
        baseline_no: Generated<number>
      }
    increment_baselines: Entity &
      Period & {
        increment_id: string
        baseline_no: number
        author_id: string
        items: Items
      }
    team_commitments: Entity & {
      increment_id: string
      team_id: string
      scenario_version: ColumnType<string, string | number, string | number>
      baseline_no: number
      state: 'PENDING' | Response | 'WITHDRAWN'
      items: Items
      decided_by: string | null
      decided_at: Date | null
      note: string | null
    }
    commitment_answers: Entity & {
      increment_id: string
      baseline_no: number
      team_id: string
      state: Response
      author_id: string
      note: string | null
    }
  }
}
export type PeriodRow = Selectable<DB['program_increments']>
export type CommitmentRow = Selectable<DB['team_commitments']>
export type ProgramRow = Selectable<DB['portfolio_programs']>
