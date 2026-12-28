import type { ColumnType, Generated, GeneratedAlways } from 'kysely'
import type {} from './index.js'

type Int64 = string | number | bigint
type Version = ColumnType<string, Int64 | undefined, Int64>
type OptionalInt64 = ColumnType<string | null, Int64 | null | undefined, Int64 | null>
type Json = Record<string, unknown>
type Entity = {
  tenant_id: string
  id: Generated<string>
  version: Version
  created_at: Generated<Date>
  updated_at: Generated<Date>
}
type Dictionary = Entity & {
  code: string
  name: string
  name_en: string
  position: number
  active: Generated<boolean>
}
type Published = Entity & {
  revision: Generated<number>
  state: 'DRAFT' | 'PUBLISHED' | 'RETIRED'
}
type Mode = 'TEAM' | 'COMPANY'
type ProjectRole = 'project_admin' | 'member' | 'viewer' | 'guest' | 'agent'
type Bookmark = Entity & {
  user_id: string
  project_id: string | null
  issue_id: string | null
}

declare module './index.js' {
  interface DB {
    issue_types: Dictionary & { level: number; parent_levels: Generated<number[]> }
    priorities: Dictionary
    resolutions: Dictionary
    statuses: Dictionary & { category: 'TODO' | 'IN_PROGRESS' | 'DONE' }
    workflows: Omit<Dictionary, 'position'>
    workflow_versions: Published & { workflow_id: string; initial_status_id: string }
    transitions: Entity & {
      workflow_version_id: string
      code: string
      name: string
      name_en: string
      position: number
      from_status_id: string
      to_status_id: string
      conditions: Generated<Json>
      validators: Generated<Json>
      form: Generated<Json>
      actions: Generated<Json>
    }
    schemes: Entity & {
      name: string
      management_mode: Generated<Mode>
      active: Generated<boolean>
    }
    scheme_versions: Published & {
      scheme_id: string
      graph: Generated<import('../../contracts/src/workflows.js').WorkflowGraph | null>
    }
    workflow_drafts: Entity & {
      author_id: string
      base_id: string
      project_id: string | null
      state: Generated<'DRAFT' | 'PUBLISHED' | 'DISCARDED'>
      graph: import('../../contracts/src/workflows.js').WorkflowGraph
      replacements: ColumnType<
        import('../../contracts/src/workflows.js').WorkflowDraft['replacements'],
        string | undefined,
        string
      >
    }
    projects: Entity & {
      key: string
      name: string
      kind: 'SOFTWARE' | 'BUSINESS'
      management_mode: Generated<Mode>
      template: Generated<string>
      template_revision: Generated<number>
      next_number: Version
      scheme_id: string
      permission_scheme_id: string | null
      default_security_level_id: Generated<string | null>
      default_assignee_id: Generated<string | null>
      settings: Generated<Json>
      archived_at: Date | null
    }
    project_members: Entity & {
      project_id: string
      user_id: string
      role: ProjectRole
      state: Generated<'ACTIVE' | 'DISABLED'>
    }
    scheme_bindings: Entity & {
      project_id: string
      type_id: string
      scheme_version_id: string
      workflow_version_id: string
      active: Generated<boolean>
    }
    favorites: Bookmark & { board_id: Generated<string | null>; filter_id: Generated<string | null> }
    recent_items: Bookmark & { viewed_at: Generated<Date> }
    project_statuses: { tenant_id: string; project_id: string; status_id: string }
    boards: Entity & {
      home_project_id: string
      is_primary: Generated<boolean>
      follows_workflow: Generated<boolean>
      parallel_sprints: Generated<boolean>
      estimate_unit: Generated<'POINTS' | 'SECONDS' | 'COUNT'>
      project_id: string | null
      filter_id: string | null
      name: string
      kind: Generated<import('../../contracts/src/templates.js').BoardKind>
      layout: Generated<Json>
    }
    board_ranks: Entity & {
      board_id: string
      issue_id: string
      rank_value: ColumnType<string, Int64, Int64>
      in_backlog: Generated<boolean>
    }
    releases: Entity & {
      project_id: string
      name: string
      description: Generated<string>
      start_date: string | null
      target_date: string | null
      state: Generated<'PLANNED' | 'RELEASED'>
      released_at: Date | null
      archived_at: Date | null
      deleted_at: Date | null
      merged_into_id: string | null
    }
    issue_releases: Entity & {
      project_id: string
      issue_id: string
      release_id: string
      kind: 'FIX' | 'AFFECTS'
    }
    release_snapshots: {
      tenant_id: string
      id: Generated<string>
      version: Version
      release_id: string
      created_at: Generated<Date>
      actor_id: string
      items: import('../../contracts/src/releases.js').ReleaseIssue[]
      warnings: import('../../contracts/src/releases.js').ReleaseWarning[]
      decision: import('../../contracts/src/releases.js').ReleaseDecision
    }
    plan_releases: Entity & { scenario_id: string; name: string; target_date: string | null }
    plan_release_members: Entity & { plan_release_id: string; release_id: string }
    report_runs: {
      id: Generated<string>
      tenant_id: string
      version: Version
      actor_id: string
      source_type: import('../../contracts/src/reports.js').ReportQuery['source_type']
      source_id: string
      snapshot_at: Date
      expires_at: Date
      permission_revision: Version
      parameters: Json
      event_ids: ColumnType<string[] | null, string[] | null | undefined, string[] | null>
    }
    report_run_items: {
      id: Generated<string>
      tenant_id: string
      version: Version
      run_id: string
      series_id: string
      issue_id: string
      segment: import('../../contracts/src/reports.js').ReportSegment
    }
    sprints: Entity & {
      board_id: string
      name: string
      goal: Generated<string>
      state: Generated<'PLANNED' | 'ACTIVE' | 'CLOSED'>
      starts_at: Date | null
      ends_at: Date | null
      started_at: Date | null
      closed_at: Date | null
      estimate_unit: 'POINTS' | 'SECONDS' | 'COUNT' | null
      event_seq: Version
    }
    sprint_memberships: {
      id: Generated<string>
      tenant_id: string
      version: Version
      sprint_id: string
      issue_id: string
      joined_at: Generated<Date>
      left_at: Date | null
    }
    sprint_items: { tenant_id: string; sprint_id: string; issue_id: string; measure: Json }
    sprint_events: {
      id: Generated<string>
      tenant_id: string
      version: Version
      sprint_id: string
      issue_id: string
      seq: GeneratedAlways<string>
      occurred_at: Generated<Date>
      event_type: 'START' | 'JOIN' | 'LEAVE' | 'REESTIMATE' | 'STATUS' | 'PROGRESS' | 'FINISH'
      before_data: Json | null
      after_data: Json | null
    }
    board_quick_filters: Entity & { board_id: string; name: string; query: string; position: number }
    board_columns: Entity & {
      wip_min: Generated<number | null>
      wip_max: Generated<number | null>
      include_subtasks: Generated<boolean>
      board_id: string
      name: string
      name_en: string
      position: number
    }
    board_column_statuses: Entity & {
      board_id: string
      column_id: string
      status_id: string
    }
    issues: Entity & {
      project_id: string
      key: string
      type_id: string
      status_id: string
      resolution_id: string | null
      summary: string
      description: Generated<string>
      creator_id: string
      reporter_id: string
      assignee_id: string | null
      priority_id: string
      security_level_id: string | null
      parent_id: string | null
      workflow_version_id: string
      resolved_at: Date | null
      flagged: Generated<boolean>
      start_date: string | null
      due_date: string | null
      points: ColumnType<string | null, number | string | null | undefined, number | string | null>
      original_seconds: OptionalInt64
      remaining_seconds: OptionalInt64
      archived_at: Date | null
      deleted_at: Date | null
      archive_operation_id: Generated<string | null>
      trash_operation_id: Generated<string | null>
      purged_at: Generated<Date | null>
      search_document: GeneratedAlways<string>
    }
    issue_keys: Entity & {
      key: string
      issue_id: string | null
      is_current: Generated<boolean>
      current_issue_id: GeneratedAlways<string | null>
    }
    issue_links: Entity & {
      source_id: string
      target_id: string
      kind: 'BLOCKS' | 'DUPLICATES' | 'RELATES'
    }
    issue_changes: {
      id: Generated<string>
      tenant_id: string
      issue_id: string
      issue_version: ColumnType<string, Int64, never>
      actor_id: string
      occurred_at: Generated<Date>
      kind: string
      before_data: Generated<Json>
      after_data: Generated<Json>
    }
    components: Entity & {
      project_id: string
      name: string
      lead_id: string | null
      auto_assign: Generated<boolean>
      active: Generated<boolean>
    }
    issue_components: Entity & {
      project_id: string
      issue_id: string
      component_id: string
      position: number
    }
    issue_labels: Entity & {
      issue_id: string
      label: string
    }
  }
}
