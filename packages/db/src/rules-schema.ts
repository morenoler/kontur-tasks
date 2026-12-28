import type { ColumnType, Generated, Selectable } from 'kysely'
import type { DB } from './index.js'
import type { RecurrenceInput, RuleDetail, RuleRun, RuleStep } from '../../contracts/src/rules.js'

type Entity = {
  id: Generated<string>
  tenant_id: string
  version: ColumnType<string, string | number | undefined, string | number>
  created_at: Generated<Date>
  updated_at: Generated<Date>
}
export type RuleRevision = Omit<RuleDetail, 'version' | 'revision' | 'state' | 'id' | 'owner_id'>
export type Instruction = { node: string; issue_id: string | null; root_id: string | null }

declare module './index.js' {
  interface DB {
    rule_agents: Entity & { project_id: string; user_id: string }
    rules: Entity & {
      owner_id: string
      state: Generated<RuleDetail['state']>
      revision: Generated<number>
      next_at: Date | null
    }
    rule_versions: Entity & {
      rule_id: string
      revision: number
      actor_id: string
      definition: RuleRevision
      trigger_event: ColumnType<string, never, never>
    }
    rule_projects: Entity & { rule_id: string; revision: number; project_id: string }
    rule_runs: Entity & {
      rule_id: string
      revision: number
      actor_id: string
      initiator_id: string | null
      project_id: string | null
      issue_id: string | null
      event_id: string | null
      scheduled_at: Date | null
      missed_from: Date | null
      state: Generated<RuleRun['state']>
      error_code: string | null
      finished_at: Date | null
      actions: Generated<number>
      elapsed_ms: Generated<number>
      sequence: Generated<number>
      next_at: Generated<Date>
      ancestry: string[]
      stack: Generated<Instruction[]>
      target_position: Generated<number>
      initialized: Generated<boolean>
    }
    rule_targets: Entity & { run_id: string; position: number; issue_id: string }
    rule_steps: Entity &
      RuleStep & {
        run_id: string
        sequence: number
        branch_target_id: string
        iteration: number
        delivery_id: string | null
      }
    issue_recurrences: Entity & {
      issue_id: string
      current_issue_id: string
      actor_id: string
      configuration: RecurrenceInput
      next_at: Date | null
      completion_id: string | null
      active: Generated<boolean>
      error_code: string | null
    }
    rule_occurrences: Entity & {
      recurrence_id: string
      issue_id: string
      scheduled_at: Date
      completion_id: string | null
    }
  }
}
export type RuleRunRow = Selectable<DB['rule_runs']>
export type RuleRow = Selectable<DB['rules']>
export type RecurrenceRow = Selectable<DB['issue_recurrences']>
export type StepRow = Selectable<DB['rule_steps']>
