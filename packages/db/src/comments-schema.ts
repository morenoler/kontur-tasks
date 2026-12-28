import type { ColumnType, Generated } from 'kysely'
import type {} from './index.js'

type Entity = {
  id: Generated<string>
  tenant_id: string
  issue_id: string
  version: ColumnType<string, number | string | bigint | undefined, number | string | bigint>
  created_at: Generated<Date>
  updated_at: Generated<Date>
}
type Authored = Entity & { author_id: string; body: string }

declare module './index.js' {
  interface DB {
    issue_votes: Omit<Entity, 'updated_at'> & { user_id: string }
    issue_watchers: Omit<Entity, 'updated_at'> & { user_id: string }
    comments: Authored & {
      parent_id: string | null
      visibility: Generated<'SHARED' | 'INTERNAL'>
      edited_at: Date | null
      deleted_at: Date | null
    }
    comment_drafts: Authored
    push_subscriptions: Omit<Entity, 'issue_id'> & {
      user_id: string
      encrypted_subscription: string
    }
    notifications: Entity & {
      event_id: string
      user_id: string
      actor_id: string
      comment_id: string | null
      channel: Generated<'IN_APP' | 'EMAIL' | 'PUSH'>
      device_id: Generated<string | null>
      message: Generated<string | null>
      kind: 'ASSIGNED' | 'MENTIONED' | 'WORKFLOW' | 'APPROVAL' | 'PARTICIPATING' | 'WATCHING' | 'INCIDENT'
      read: Generated<boolean>
    }
  }
}
