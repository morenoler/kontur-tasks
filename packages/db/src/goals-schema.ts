import type { Generated, ColumnType, Selectable } from 'kysely'
import type { Goal, GoalLink, Team } from '../../contracts/src/goals.js'
import type { DB } from './index.js'

type Entity = {
  id: Generated<string>
  tenant_id: string
  version: ColumnType<string, string | number | undefined, string | number>
  created_at: Generated<Date>
  updated_at: Generated<Date>
}
declare module './index.js' {
  interface DB {
    teams: Entity & Pick<Team, 'name' | 'description' | 'owner_id' | 'board_id'>
    team_members: Entity & { team_id: string; user_id: string }
    goals: Entity &
      Pick<
        Goal,
        | 'name'
        | 'description'
        | 'owner_id'
        | 'team_id'
        | 'start_date'
        | 'end_date'
        | 'labels'
        | 'state'
        | 'unit'
        | 'baseline'
        | 'target'
      > & { current_value: number | null }
    goal_links: Entity &
      Pick<GoalLink, 'kind' | 'sync_dates' | 'sync_name' | 'sync_labels'> & {
        goal_id: string
        issue_id: string | null
        project_id: string | null
        is_primary: boolean
      }
    goal_updates: Entity & {
      goal_id: string
      goal_version: string
      author_id: string
      body: string
      state: Goal['state']
      current_value: number | null
      link_ids: string[]
    }
    goal_subscriptions: Entity & { goal_id: string; user_id: string }
    goal_notices: Entity & { update_id: string; user_id: string; read: Generated<boolean> }
  }
}
export type GoalRow = Selectable<DB['goals']>
export type UpdateRow = Selectable<DB['goal_updates']>
export type LinkRow = Selectable<DB['goal_links']>
