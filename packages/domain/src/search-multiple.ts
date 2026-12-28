import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import { boardFilterVisible } from './board-source.js'
import type { Context } from './context.js'
import { jqlError, operands, type Condition, type Expression, type MultipleField, type Value } from './jql.js'
import { issueVisible, projectVisible } from './permissions.js'

type Named = Exclude<MultipleField, 'labels'>
function source(ctx: Context, field: Named) {
  if (field === 'sprint')
    return sql`select f.id,f.name,p.key as project from public.sprints f
 join public.boards b on b.tenant_id=f.tenant_id and b.id=f.board_id
 join public.projects p on p.tenant_id=b.tenant_id and p.id=b.home_project_id
 where ${projectVisible(ctx, 'p', true)} and ${boardFilterVisible(ctx)}`
  const table = field === 'component' ? sql`public.components` : sql`public.releases`
  return sql`select f.id,f.name,p.key as project from ${table} f join public.projects p on p.id=f.project_id and p.tenant_id=f.tenant_id
 where ${projectVisible(ctx, 'p', true)} ${field === 'fixVersion' ? sql`and f.deleted_at is null` : sql``}`
}
// An AND restricts its own subtree. A sibling OR branch can never silently
// qualify an ambiguous name in a different branch.
function scopes(expr: Expression, projects = new Map<Condition, string>(), scope?: string) {
  if (expr.kind === 'condition') {
    if (scope) projects.set(expr, scope)
    return projects
  }
  if (expr.kind === 'and') {
    const project = expr.children.find(
      (n): n is Condition => n.kind === 'condition' && n.field === 'project' && n.operator === '=',
    )
    if (project) scope = project.value!.text
  }
  for (const child of expr.children) scopes(child, projects, scope)
  return projects
}
export async function resolveSets(tx: Tx, ctx: Context, expr: Expression, clauses: Condition[]) {
  const ids = new Map<Value, string>()
  const projects = scopes(expr)
  for (const kind of ['fixVersion', 'component', 'sprint'] as const) {
    const filters = clauses.filter((c) => c.field === kind && operands(c).length)
    if (!filters.length) continue
    const values = filters.flatMap(operands)
    const { rows } = await sql<{
      id: string
      name: string
      project: string
    }>`select * from (${source(ctx, kind)}) as candidates
 where candidates.id=any(${values.filter((v) => v.kind === 'uuid').map((v) => v.text)}::uuid[])
 or lower(candidates.name collate pg_catalog."pg_c_utf8")=any(${values.map((v) => v.text.normalize('NFC').toLowerCase())}::text[])`.execute(
      tx,
    )
    for (const c of filters)
      for (const v of operands(c)) {
        const scope = projects.get(c)
        const matches = rows.filter((r) =>
          v.kind === 'uuid'
            ? r.id === v.text
            : (!scope || r.project === scope) &&
              r.name.toLowerCase() === v.text.normalize('NFC').toLowerCase(),
        )
        if (matches.length !== 1)
          jqlError(
            v.position,
            'visible name or UUID',
            matches.length ? 'Имя неоднозначно. Уточните проект или укажите UUID.' : 'Значение недоступно.',
            'JQL_VALUE',
          )
        ids.set(v, matches[0]!.id)
      }
  }
  return ids
}
function collection(ctx: Context, field: MultipleField) {
  if (field === 'labels')
    return sql`select lower(m.label collate pg_catalog."pg_c_utf8") as id,m.label as name
 from public.issue_labels m where m.tenant_id=i.tenant_id and m.issue_id=i.id`
  if (field === 'component')
    return sql`select c.id::text,c.name
 from public.issue_components m join public.components c on c.tenant_id=m.tenant_id and c.id=m.component_id
 where m.tenant_id=i.tenant_id and m.issue_id=i.id`
  if (field === 'fixVersion')
    return sql`select r.id::text,r.name
 from public.issue_releases m join public.releases r on r.tenant_id=m.tenant_id and r.id=m.release_id
 where m.tenant_id=i.tenant_id and m.issue_id=i.id and m.kind='FIX' and r.deleted_at is null`
  return sql`select f.id::text,f.name,f.state
 from public.sprint_items m join public.sprints f on f.tenant_id=m.tenant_id and f.id=m.sprint_id
 join public.boards b on b.tenant_id=f.tenant_id and b.id=f.board_id
 join public.projects bp on bp.tenant_id=b.tenant_id and bp.id=b.home_project_id
 where m.tenant_id=i.tenant_id and m.issue_id=i.id and ${projectVisible(ctx, 'bp', true)} and ${boardFilterVisible(ctx)}`
}
export function manyValues(ctx: Context, field: MultipleField, project: boolean) {
  const agg = project
    ? sql`coalesce(jsonb_agg(v.name order by v.name,v.id),'[]'::jsonb)`
    : sql`min(v.name collate pg_catalog."pg_c_utf8")`
  return sql`(select ${agg} from (${collection(ctx, field)}) v)`
}
export function inCollection(ctx: Context, c: Condition, field: MultipleField, ids: Map<Value, string>) {
  const rows = collection(ctx, field)
  const empty = sql`not exists(select from (${rows}) v)`
  if (c.operator === 'IS EMPTY') return empty
  if (c.operator === 'IS NOT EMPTY') return sql`not (${empty})`
  const values = operands(c).map((v) =>
    field === 'labels' ? v.text.normalize('NFC').toLowerCase() : ids.get(v)!,
  )
  const match = c.set?.kind === 'openSprints' ? sql`v.state='ACTIVE'` : sql`v.id=any(${values}::text[])`
  const negative = c.operator === '!=' || c.operator === 'NOT IN'
  // bool_or over zero records returns NULL, excluding empty collections for
  // both positive and negative membership tests.
  return sql`(select ${negative ? sql`not` : sql``} bool_or(${match}) from (${rows}) v)`
}
export function neighbors(ctx: Context, key: string, negative: boolean) {
  // Both positive and negative tests require a readable anchor. An inaccessible
  // issue must never turn a negative predicate into an unfiltered result.
  return sql`exists(select from public.issues anchor where anchor.key=${key} and ${issueVisible(ctx, 'anchor')}
 and ${negative ? sql`not` : sql``} exists(select from public.issue_links edge
 where edge.tenant_id=i.tenant_id and ((edge.source_id=anchor.id and edge.target_id=i.id)
 or (edge.target_id=anchor.id and edge.source_id=i.id))))`
}
