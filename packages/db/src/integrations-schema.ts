import type { ColumnType, Generated } from 'kysely'
import type { Connection, Token, Webhook, Manifest } from '../../contracts/src/integrations.js'
import type {} from './index.js'

type Revision = ColumnType<string, string | number | undefined, string | number>
type Entity = {
  id: Generated<string>
  tenant_id: string
  created_at: Generated<Date>
  updated_at: Generated<Date>
  version: Revision
}
type ObjectScope = { connection_id: string; project_id: string }
type LinkKind = 'COMMIT' | 'BUILD'
declare module './index.js' {
  interface DB {
    personal_tokens: Entity &
      Pick<Token, 'scopes' | 'name'> & {
        extension_id: Generated<string | null>
        asset_source_id: Generated<string | null>
        user_id: string
        digest: string
        expires_at: Date
        revoked_at: Generated<Date | null>
      }
    connection_secrets: Entity & { sealed: string }
    connections: Entity &
      Pick<Connection, 'name' | 'provider' | 'external_account' | 'reader_ids' | 'scopes'> & {
        owner_id: string
        project_scope: string[]
        endpoint_origin: string | null
        secret_ref: string | null
        last_sync_at: Generated<Date | null>
        state: Generated<Connection['state']>
        input_sequence: Revision
        max_age_minutes: Generated<number>
      }
    external_mappings: Entity & {
      connection_id: string
      kind: string
      external_id: string
      local_id: string
      source_revision: Revision
    }
    inbound_events: Entity & {
      connection_id: string
      external_id: string
      digest: string
      state: Generated<'ACCEPTED' | 'APPLIED' | 'IGNORED'>
    }
    webhook_subscriptions: Entity &
      Pick<Webhook, 'connection_id' | 'events' | 'message_version' | 'filter_id'> & {
        extension_id: Generated<string | null>
        owner_id: string
        active: Generated<boolean>
      }
    webhook_candidates: Entity & { subscription_id: string; event_id: string }
    integration_dispatches: Entity &
      ObjectScope & {
        subscription_id: string | null
        source_event_id: string | null
        delivery_id: string
        action_id: string | null
        subject_id: string
        issue_id: string | null
        body: Record<string, unknown>
      }
    integration_attempts: Entity & {
      delivery_id: string
      attempt: number
      status: number | null
      code: string
    }
    extension_installs: Entity & {
      connection_id: Generated<string | null>
      installed_by: string
      manifest: Manifest
      grants: Manifest['scopes']
      state: Generated<'ACTIVE' | 'REVOKED'>
    }
    dev_objects: Entity &
      ObjectScope & {
        kind: 'BRANCH' | 'COMMIT' | 'PULL_REQUEST' | 'BUILD' | 'DEPLOYMENT' | 'FEATURE_FLAG'
        external_id: string
        revision: Revision
        state: string
        url: string
        service: string | null
        environment: string | null
        occurred_at: Date
        completed_at: Date | null
        metadata: Record<string, unknown>
      }
    dev_deliveries: Entity &
      ObjectScope & { delivery_id: string; digest: string; state: 'APPLIED' | 'IGNORED'; object_id: string }
    dev_references: Entity & ObjectScope & { from_id: string; kind: LinkKind; external_id: string }
    dev_object_edges: Entity & ObjectScope & { from_id: string; to_id: string; relation: LinkKind }
    dev_issue_links: Entity & { dev_object_id: string; issue_id: string }
    release_templates: Entity & {
      project_id: string
      name: string
      fields: string[]
      group_by: 'TYPE' | 'NONE'
    }
    chat_proposals: Entity &
      ObjectScope & {
        inbound_id: string
        external_user: string
        user_id: string
        message_id: string
        message_url: string
        message_text: string
        issue_id: string | null
      }
    external_issue_links: Entity & {
      connection_id: string
      issue_id: string
      external_id: string
      kind: 'PAGE' | 'MESSAGE'
      url: string
      title: string
    }
    provider_deliveries: Entity &
      ObjectScope & {
        actor_id: string
        delivery_id: string
        preview_id: string | null
        issue_id: string | null
        destination: string
        operation: 'DRAFT' | 'NOTIFY'
        result_url: Generated<string | null>
      }
    release_note_previews: Entity & {
      request: Record<string, unknown>
      release_id: string
      user_id: string
      connection_id: string
      destination: string
      digest: string
      expires_at: Date
    }
  }
}
