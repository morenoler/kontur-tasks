import { sql } from 'kysely'
import type { PlannedRow } from '../../db/src/batch-schema.js'
import type { Tx } from '../../db/src/index.js'
import type { Context } from './context.js'
import { issueVisible } from './permissions.js'

export type Source = {
  id: string
  version: string
  parent_id: string | null
  level: number
  project_id: string
  workflow_version_id: string
  scheme_version_id: string
  archived_at: Date | null
  type_id: string
  status_id: string
  key: string
  status_name: string
}
export async function batchSources(tx: Tx, ctx: Context, ids: string[], archived = false) {
  const { rows } =
    await sql<Source>`select i.id,i.version,i.parent_id,t.level,i.project_id,i.workflow_version_id,
  b.scheme_version_id,i.archived_at,i.type_id,i.status_id,i.key,st.name as status_name
  from public.issues i join public.issue_types t on t.tenant_id=i.tenant_id and t.id=i.type_id
  join public.statuses st on st.tenant_id=i.tenant_id and st.id=i.status_id
  join public.scheme_bindings b on b.tenant_id=i.tenant_id and b.project_id=i.project_id and b.type_id=i.type_id and b.active
  where i.id=any(${ids}::uuid[]) and ${issueVisible(ctx, 'i', !archived)}`.execute(tx)
  return new Map(rows.map((r) => [r.id, r]))
}
export function baseRow(source: Source | undefined, group_id: string, root = true): PlannedRow {
  return {
    group_id,
    root,
    project_id: source?.project_id ?? null,
    issue_id: source?.id ?? null,
    expected_version: source?.version ?? null,
    workflow_version_id: source?.workflow_version_id ?? null,
    scheme_version_id: source?.scheme_version_id ?? null,
    command: null,
    preview: null,
  }
}
