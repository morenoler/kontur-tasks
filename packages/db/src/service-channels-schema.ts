import type { Generated, ColumnType, Selectable } from 'kysely'
import type { DB } from './index.js'
import type { ServiceChannel, ChannelEnvelope, ChannelReceipt } from '../../contracts/src/service-channels.js'
type Entity = {
  id: Generated<string>
  tenant_id: string
  version: ColumnType<string, string | number | undefined, string | number>
  created_at: Generated<Date>
  updated_at: Generated<Date>
  brand_id: string
}
declare module './index.js' {
  interface DB {
    service_channels: Entity & Omit<ServiceChannel, 'id' | 'version'> & { sealed_key: string }
    channel_threads: Entity & { channel_id: string; request_id: string }
    channel_messages: Entity &
      Omit<ChannelReceipt, 'id' | 'version'> & {
        channel_id: string
        external_event_id: string
        fingerprint: string
        sender_email: string
        sender_id: string | null
        confirmed_at: Date | null
        payload: ChannelEnvelope | null
        attempts: Generated<number>
      }
  }
}
export type ChannelRow = Selectable<DB['service_channels']>
export type MessageRow = Selectable<DB['channel_messages']>
