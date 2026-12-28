import type { ColumnType, Generated, GeneratedAlways, Selectable } from 'kysely'
import type { DB } from './index.js'
import type { DiscoveryGrant, DiscoveryViewInput, IdeaField } from '../../contracts/src/discovery.js'
import type { IdeaStage, ideaEvents } from '../../contracts/src/discovery-options.js'

export type DiscoveryRow = {
  id: Generated<string>
  tenant_id: string
  version: ColumnType<string, string | number | undefined, string | number>
  created_at: Generated<Date>
  updated_at: Generated<Date>
}
type Scoped = DiscoveryRow & { project_id: string }
type Ref = DiscoveryRow & { idea_id: string }
type Decimal = ColumnType<string, number | string, number | string>
type NullableDecimal = ColumnType<string | null, number | string | null | undefined, number | string | null>
type Fields = Record<string, string | number | boolean>
declare module './index.js' {
  interface DB {
    discovery_settings: Scoped & { fields: Generated<IdeaField[]> }
    idea_types: Scoped & { name: string; active: Generated<boolean> }
    discovery_grants: Scoped & DiscoveryGrant
    idea_views: Scoped & DiscoveryViewInput & { removed_at: Date | null }
    ideas: Scoped & {
      type_id: string
      owner_id: string
      created_by: string
      title: string
      problem: string
      hypothesis: string
      expected_effect: string
      metric: string
      target: Decimal
      actual: NullableDecimal
      measured_at: Date | null
      stage: Generated<IdeaStage>
      rejection_reason: string | null
      reach: number | null
      impact: NullableDecimal
      confidence_pct: NullableDecimal
      effort: NullableDecimal
      rice: GeneratedAlways<string | null>
      rank_value: number
      start_date: string | null
      end_date: string | null
      mode: Generated<'COUNT' | 'POINTS'>
      level: Generated<number>
      fields: Generated<Fields>
    }
    idea_votes: Ref & { user_id: string }
    idea_deliveries: Ref & { issue_id: string }
    idea_links: Scoped & { problem_id: string; solution_id: string }
    idea_events: Ref & {
      actor_id: string
      action: (typeof ideaEvents)[number]
      stage: IdeaStage
      body: string | null
    }
  }
}
export type IdeaRow = Selectable<DB['ideas']>
export type IdeaEventAction = Selectable<DB['idea_events']>['action']
