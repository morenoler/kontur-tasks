import type { ColumnType, Generated } from 'kysely'
import type { FilterGrant, SubscriptionInput } from '../../contracts/src/search.js'
import type {} from './index.js'

type Entity = {
  tenant_id: string
  id: Generated<string>
  version: ColumnType<string, number | undefined, number>
  created_at: Generated<Date>
  updated_at: Generated<Date>
}

declare module './index.js' {
  interface DB {
    filter_grants: Entity & FilterGrant & { filter_id: string }
    filter_subscriptions: Entity & SubscriptionInput & { filter_id: string; next_at: Date }
    filter_digests: Entity & {
      subscription_id: string
      recipient_id: string
      scheduled_at: Date
      issue_ids: string[]
    }
  }
}
