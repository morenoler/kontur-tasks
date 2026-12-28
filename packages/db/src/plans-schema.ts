import type { Generated, ColumnType, Selectable } from 'kysely'
import type {
  CreatePlan,
  PlanSource,
  PlanView,
  PlanCapacity,
  PlanAllocation,
  PlanValues,
  PlanWarning,
} from '../../contracts/src/plan-model.js'
import type { DB } from './index.js'

type Entity = {
  id: Generated<string>
  tenant_id: string
  version: ColumnType<string, string | number | undefined, string | number>
  created_at: Generated<Date>
  updated_at: Generated<Date>
}
export type SnapshotRelations = {
  before: { issue_id: string; due_date: string | null; version: number }[]
  after: { issue_id: string; start_date: string | null; version: number }[]
  missing_before: boolean
  missing_after: boolean
  team_ids: string[]
  imported_team_id?: string
  ranks: Record<string, string>
  sprint_ids: string[]
  priority_order: number
}
type Numeric = ColumnType<string | null, number | null, never>
declare module './index.js' {
  interface DB {
    plans: Entity & Omit<CreatePlan, 'sources'> & { author_id: string }
    plan_sources: Entity & PlanSource & { plan_id: string }
    plan_projects: { tenant_id: string; plan_id: string; project_id: string }
    portfolio_initiatives: Entity & { project_id: string; name: string }
    portfolio_parents: Entity & { issue_id: string; parent_id: string }
    plan_snapshots: Entity & {
      plan_id: string
      snapshot_at: Date
      sources: ColumnType<PlanSource[], string, never>
    }
    plan_snapshot_items: {
      tenant_id: string
      snapshot_id: string
      issue_id: string
      base_version: ColumnType<string, number | string, never>
      start_date: string | null
      due_date: string | null
      points: Numeric
      seconds: Numeric
      team_id: string | null
      initiative_id: string | null
      dependencies: SnapshotRelations
    }
    plan_scenarios: Entity & {
      plan_id: string
      name: string
      snapshot_id: string
      snapshot_at: Date
      view_settings: PlanView
      skipped: ColumnType<PlanWarning[], string | undefined, string>
    }
    plan_changes: {
      tenant_id: string
      scenario_id: string
      snapshot_id: string
      issue_id: string
      base_version: ColumnType<string, number | string, never>
      base_values: PlanValues
      changes: Partial<PlanValues>
      automatic: Generated<boolean>
    }
    plan_capacities: Entity &
      Omit<PlanCapacity, 'capacity' | 'sprint_id'> & {
        capacity: ColumnType<string, number, never>
        sprint_id: string | null
        scenario_id: string
      }
    plan_allocations: Entity & PlanAllocation & { scenario_id: string }
  }
}
export type PlanRecord = Selectable<DB['plans']>
export type ScenarioRecord = Selectable<DB['plan_scenarios']>
export type ChangeRecord = Selectable<DB['plan_changes']>
export type SnapshotItem = Selectable<DB['plan_snapshot_items']>
