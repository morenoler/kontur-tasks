export type TenantRole = 'owner' | 'admin' | 'member' | 'guest' | 'customer'
export type ProjectRole = 'project_admin' | 'member' | 'viewer' | 'guest' | 'agent'
export type Category = 'TODO' | 'IN_PROGRESS' | 'DONE'
export interface Person {
  id: string
  name: string
}
export interface Profile extends Person {
  email: string
  locale: 'ru' | 'en'
  timezone: string
  preferences: Record<string, unknown>
  version: number
}
export interface Tenant {
  membership_id?: string
  membership_version?: number
  id: string
  slug: string
  name: string
  role: TenantRole
  timezone: string
  access_revision: number
}
export interface Me {
  user: Profile
  tenants: Tenant[]
  csrf_token: string
}
export interface Member {
  id: string
  user_id: string
  name: string
  email: string
  role: TenantRole
  state: 'ACTIVE' | 'DISABLED'
  version: number
}
export interface Invitation {
  id: string
  email: string
  roles: string[]
  project_id: string | null
  expires_at: string
  version: number
}
export interface DictionaryEntry {
  id: string
  name: string
  code: string
  name_en: string
}
export interface Status extends DictionaryEntry {
  category: Category
}
export interface IssueType extends DictionaryEntry {
  level: number
}
export interface ProjectUser extends Person {
  role: ProjectRole
  assignable: boolean
}
export interface Project {
  id: string
  key: string
  name: string
  kind: import('./templates.js').ProjectKind
  management_mode: 'TEAM' | 'COMPANY'
  start_view?: import('./navigation.js').ProjectView
  backlog_enabled?: boolean
  board_id: string
  version: number
  permissions: string[]
  favorite: boolean
  archived_at: string | null
}
export interface ProjectDetail extends Project {
  template: import('./templates.js').ProjectTemplate
  scheme_id: string
  scheme_revision: number
  board_kind: import('./templates.js').BoardKind
  default_security_level_id?: string | null
  default_assignee_id?: string | null
  template_revision: number
  can_restore?: boolean
  types: IssueType[]
  priorities: DictionaryEntry[]
  statuses: Status[]
  resolutions: DictionaryEntry[]
  members: ProjectUser[]
  direct_members?: ProjectUser[]
  settings: Record<string, unknown>
}
export interface IssueRef {
  id: string
  key: string
  summary: string
}
export interface Issue extends IssueRef {
  version: number
  project_id: string
  type_id: string
  type: IssueType
  status_id: string
  status: Status
  priority_id: string
  priority: DictionaryEntry
  assignee_id: string | null
  assignee: Person | null
  due_date: string | null
  flagged: boolean
  parent_id: string | null
  labels: string[]
  points: number | null
  updated_at: string
}
export interface IssueLink {
  id: string
  version: number
  kind: 'BLOCKS' | 'DUPLICATES' | 'RELATES'
  direction: 'OUTGOING' | 'INCOMING' | 'BOTH'
  issue: IssueRef
  can_remove: boolean
}
export interface IssueDetail extends Issue {
  custom_fields: import('./fields.js').DisplayField[]
  archived_at: string | null
  security_level_id: string | null
  security_level: { id: string; name: string } | null
  description: string
  creator: Person
  reporter: Person
  reporter_id: string
  resolution_id: string | null
  resolution: DictionaryEntry | null
  resolved_at: string | null
  parent: IssueRef | null
  children: IssueRef[]
  links: IssueLink[]
  permissions: string[]
  start_date: string | null
  created_at: string
  favorite: boolean
  watching: boolean
  voted: boolean
  vote_count: number
  original_seconds: number | null
  remaining_seconds: number | null
  spent_seconds: number
  components: import('./components.js').ComponentRef[]
  releases: import('./releases.js').IssueReleases
}
export interface Transition {
  id: string
  assign_current?: boolean
  code: string
  name: string
  name_en: string
  to_status: Status
  fields: {
    custom_fields?: import('./fields.js').DisplayField[]
    resolution_id?: { required: boolean; options: DictionaryEntry[] }
  }
  workflow_version_id: string
}
export interface Home {
  issues: Issue[]
  recent_projects: Project[]
  recent_issues: IssueRef[]
  recommendations: IssueRef[]
  discussions: (IssueRef & { commented_at: string })[]
  favorites: {
    projects: Project[]
    issues: IssueRef[]
    boards: { id: string; name: string; project_key: string }[]
    filters: { id: string; name: string }[]
  }
}
export interface AuditEntry {
  id: string
  actor_id: string | null
  action: string
  target_id: string | null
  target_type: string
  outcome: 'SUCCESS' | 'DENIED' | 'ERROR'
  trace_id: string
  occurred_at: string
  changes: Record<string, unknown>
}
export interface IssueComment {
  attachment_count?: number
  id: string
  issue_id: string
  parent_id: string | null
  version: number
  author: Person
  body: string
  visibility: 'SHARED' | 'INTERNAL'
  created_at: string
  updated_at: string
  deleted_at: string | null
}
export interface HistoryEntry {
  id: string
  issue_id: string
  actor: Person
  version: number
  action: string
  occurred_at: string
  changes: Record<string, { from: unknown; to: unknown }>
}
