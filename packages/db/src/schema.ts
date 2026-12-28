import type { ColumnType, Generated } from 'kysely'

// node-postgres returns bigint as a string to avoid losing precision.
type Int64 = string | number | bigint
type Version = ColumnType<string, Int64 | undefined, Int64>
type JsonObject = Record<string, unknown>
type State = 'ACTIVE' | 'DISABLED'
type Times = { created_at: Generated<Date>; updated_at: Generated<Date> }
type Entity = Times & { id: Generated<string>; version: Version }
type DeliveryFields = {
  mail_after: Generated<Date>
  mail_attempt: Generated<number>
  mail_sent_at: Generated<Date | null>
}
type TenantEntity = Entity & { tenant_id: string }
type Token = {
  id: Generated<string>
  user_id: string
  digest: string
  created_at: Generated<Date>
  expires_at: Date
  revoked_at: Date | null
}

export type MembershipRole = 'owner' | 'admin' | 'member' | 'guest' | 'customer'

export type BaseSchema = {
  schema_migrations: {
    name: string
    checksum: string
    applied_at: Generated<Date>
  }
  tenants: Entity & {
    slug: string
    name: string
    timezone: Generated<string>
    state: Generated<State>
    access_revision: Version
  }
  users: Entity & {
    directory_owner: Generated<string | null>
    email: string
    name: string
    locale: Generated<string>
    timezone: Generated<string>
    preferences: Generated<JsonObject>
    state: Generated<State>
    email_verified_at: Date | null
    password_hash: string
    form_service: Generated<boolean>
  }
  memberships: TenantEntity & {
    user_id: string
    role: Generated<MembershipRole>
    state: Generated<State>
  }
  invitations: TenantEntity &
    DeliveryFields & {
      email: string
      roles: string[]
      project_id: string | null
      digest: string
      invited_by: string
      expires_at: Date
      accepted_at: Date | null
      revoked_at: Date | null
    }
  sessions: Token & {
    identity_org: Generated<string | null>
    csrf_digest: string
    last_seen_at: Generated<Date>
  }
  auth_tokens: Token & DeliveryFields & { purpose: string }
  login_attempts: {
    id: Generated<string>
    subject_digest: string
    attempted_at: Generated<Date>
  }
  outbox_events: {
    id: Generated<string>
    tenant_id: string
    aggregate_type: string
    aggregate_id: string
    aggregate_version: ColumnType<string, Int64, never>
    event_seq: Generated<number>
    event_type: string
    schema_version: Generated<number>
    actor_id: string | null
    correlation_id: string
    causation_id: string | null
    payload: Generated<JsonObject>
    occurred_at: Generated<Date>
  }
  deliveries: TenantEntity & {
    event_id: string
    consumer: string
    state: Generated<'PENDING' | 'PROCESSING' | 'SUCCEEDED' | 'FAILED' | 'UNKNOWN'>
    attempt: Generated<number>
    next_at: Generated<Date>
    lease_until: Date | null
    lease_token: string | null
    error_code: string | null
  }
  processed_events: {
    id: Generated<string>
    tenant_id: string
    consumer: string
    event_id: string
    processed_at: Generated<Date>
  }
  audit_log: {
    id: Generated<string>
    tenant_id: string
    actor_id: string | null
    subject_id: string | null
    action: string
    target_type: string
    target_id: string | null
    outcome: 'SUCCESS' | 'DENIED' | 'ERROR'
    changes: Generated<JsonObject>
    trace_id: string
    occurred_at: Generated<Date>
  }
  idempotency_records: TenantEntity & {
    access_revision: string | null
    subject_id: string
    method: string
    path: string
    key: string
    fingerprint: string
    response_status: number | null
    response_body: ColumnType<unknown, unknown, unknown>
    response_headers: JsonObject | null
    expires_at: Generated<Date>
  }
}
