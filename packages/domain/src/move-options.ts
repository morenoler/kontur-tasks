import { sql } from 'kysely'
import type { MoveOptions } from '../../contracts/src/batches.js'
import type { Tx } from '../../db/src/index.js'
import type { Source } from './batch-sources.js'
import type { Context } from './context.js'
import { fieldRules } from './issue-fields.js'
import { issueVisible, requireProject } from './permissions.js'

// Only source values in this selection, including automatically selected
// subtasks. Never return identifiers of hidden children or off-screen fields.
export async function moveOptions(tx: Tx, ctx: Context, selected: Source[]): Promise<MoveOptions | null> {
  const project_id = selected[0]!.project_id
  if (!(await requireProject(tx, ctx, project_id)).permissions.includes('issue.move')) return null
  const ids = new Set(selected.map((r) => r.id))
  const roots = selected.filter((r) => !(r.level === -1 && r.parent_id && ids.has(r.parent_id)))
  const parents = roots.filter((r) => r.level === 0).map((r) => r.id)
  const { rows } = await sql<{
    id: string
    type_id: string
    status_id: string
    level_id: string | null
    name: string | null
    assigned: boolean
  }>`
  select i.id,i.type_id,i.status_id,l.id as level_id,l.name,i.assignee_id is not null as assigned
    from public.issues i
    join public.issue_types t on t.id=i.type_id and t.tenant_id=i.tenant_id
    left join public.issues p on p.id=i.parent_id and p.tenant_id=i.tenant_id
    left join public.security_levels l on l.tenant_id=i.tenant_id and l.id=case when t.level=-1 then p.security_level_id else i.security_level_id end
    where (i.id=any(${[...ids]}::uuid[]) or (i.parent_id=any(${parents}::uuid[]) and t.level=-1))
    and ${issueVisible(ctx)} order by i.key limit 1001`.execute(tx)
  const all = rows.map((r) => r.id)
  const types = [...new Set(rows.map((r) => r.type_id))]
  const components = await tx
    .selectFrom('issue_components as l')
    .innerJoin('components as c', 'c.id', 'l.component_id')
    .where(sql<boolean>`l.issue_id=any(${all}::uuid[])`)
    .select(['c.id', 'c.name'])
    .distinct()
    .orderBy('c.name')
    .execute()
  const releases = await tx
    .selectFrom('issue_releases as l')
    .innerJoin('releases as r', 'r.id', 'l.release_id')
    .where(sql<boolean>`l.issue_id=any(${all}::uuid[])`)
    .select(['r.id', 'r.name'])
    .distinct()
    .orderBy('r.name')
    .execute()
  const stored = await tx
    .selectFrom('issue_field_values as v')
    .innerJoin('issues as i', 'i.id', 'v.issue_id')
    .where(sql<boolean>`v.issue_id=any(${all}::uuid[])`)
    .select(['v.field_id', 'i.type_id'])
    .distinct()
    .execute()
  const fields = new Map<string, MoveOptions['fields'][number]>()
  for (const type_id of new Set(stored.map((r) => r.type_id))) {
    const used = new Set(stored.filter((r) => r.type_id === type_id).map((r) => r.field_id))
    for (const { id, name, kind, readable } of await fieldRules(tx, ctx, { project_id, type_id }, 'VIEW'))
      if (readable && used.has(id)) fields.set(id, { id, name, kind })
  }
  const levels = new Map<string, string>()
  for (const r of rows) if (r.level_id && r.name) levels.set(r.level_id, r.name)
  return {
    types,
    statuses: [...new Set(rows.map((r) => r.status_id))],
    levels: [...levels].map(([id, name]) => ({ id, name })),
    components,
    releases,
    fields: [...fields.values()],
    assigned: rows.some((r) => r.assigned),
    unrestricted: rows.some((r) => !r.level_id),
    parent: roots.some((r) => r.level === -1)
      ? 'REQUIRED'
      : roots.some((r) => r.parent_id)
        ? 'OPTIONAL'
        : 'NONE',
  }
}
