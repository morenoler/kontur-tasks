import type { Generated, ColumnType, Selectable } from 'kysely'
import type { FormInput } from '../../contracts/src/forms.js'
import type { DB } from './index.js'

type Entity = {
  id: Generated<string>
  tenant_id: string
  version: ColumnType<string, string | number | undefined, string | number>
  created_at: Generated<Date>
  updated_at: Generated<Date>
}
export type ServiceChannel = 'PORTAL' | 'EMAIL' | 'CHAT' | 'WIDGET'
export type ProfileField = 'organizations' | 'requests' | 'terms' | 'products' | 'notes'
type Branded = Entity & { brand_id: string }
type Answers = FormInput['answers']
declare module './index.js' {
  interface DB {
    service_brands: Entity & {
      project_id: string
      profile_role_version: Generated<string>
      slug: string
      name: string
      locale: 'ru' | 'en'
      theme: string
      channels: ServiceChannel[]
      team_ids: Generated<string[]>
      assistant: Generated<string>
    }
    portals: Branded & { slug: string; name: string; enabled: Generated<boolean> }
    customer_profiles: Branded & {
      user_id: string
      active: Generated<boolean>
      products: Generated<string[]>
      terms: Generated<string>
      notes: Generated<string>
    }
    profile_field_grants: Branded & {
      user_id: string | null
      role: Generated<'agent' | 'project_admin' | null>
      field: ProfileField
      can_read: boolean
      can_write: boolean
    }
    customer_orgs: Branded & { name: string; active: Generated<boolean> }
    customer_org_members: Branded & { org_id: string; user_id: string }
    request_types: Branded & {
      portal_id: string
      project_id: string
      type_id: string
      name: string
      form_id: string
      form_revision_id: string
      status_map: Record<string, string>
      enabled: Generated<boolean>
    }
    brand_routes: Branded & { project_id: string; service_name: string | null; position: number }
    service_requests: Branded & {
      portal_id: string
      project_id: string
      request_type_id: string
      issue_id: string
      requester_id: string
      channel: ServiceChannel
      answers: Answers
      form_revision_id: string
      public_summary: string
      service_title: string
      public_status: string
      closed: Generated<boolean>
      assignment_revision: Generated<string>
      shared_org_id: string | null
    }
    request_participants: Branded & { request_id: string; user_id: string }
    request_forms: Entity & {
      request_id: string
      form_revision_id: string
      visibility: 'SHARED' | 'INTERNAL'
      author_id: string
      answers: Answers | null
      answered_by: string | null
    }
    portal_notices: Entity & {
      request_id: string
      user_id: string
      approval_id: string | null
      comment_id: string | null
    }
    request_events: Entity & { request_id: string; actor_id: string; kind: string; comment_id: string | null }
  }
}
export type RequestRow = Selectable<DB['service_requests']>
export type BrandRow = Selectable<DB['service_brands']>
export type PortalTypeRow = Selectable<DB['request_types']>
