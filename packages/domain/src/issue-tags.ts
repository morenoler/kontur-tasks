import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { Context } from './context.js'
import { invalid } from './errors.js'
import { canAssign } from './permissions.js'

type Tags = { labels?: string[]; component_ids?: string[] }
type Diff = Record<string, string[]>
export async function prepareTags(tx: Tx, ctx: Context, project: string, input: Tags, issue?: string) {
  const before: Diff = {},
    after: Diff = {}
  const changes: Tags = {}
  let lead: string | null = null
  if (input.labels) {
    const labels = input.labels.map((label) => label.normalize('NFC'))
    const current = issue
      ? (
          await tx
            .selectFrom('issue_labels')
            .select('label')
            .where('issue_id', '=', issue)
            .orderBy('label')
            .execute()
        ).map((r) => r.label)
      : []
    // Compare sets, preserving spelling. A case change is a visible change.
    const old = new Set(current)
    if (labels.length !== current.length || labels.some((label) => !old.has(label))) {
      const valid = await sql<{
        ok: boolean
      }>`SELECT count(DISTINCT lower(value COLLATE pg_catalog."pg_c_utf8")) = count(*)
       AND coalesce(bool_and(value COLLATE pg_catalog."pg_c_utf8" !~ '[[:space:]]'),true) AS ok
       FROM unnest(${labels}::text[]) AS values_list(value)`.execute(tx)
      if (!valid.rows[0]?.ok) invalid('labels')
      changes.labels = labels
      if (issue) before.labels = current
      after.labels = labels
    }
  }
  if (input.component_ids) {
    const ids = input.component_ids.map((id) => id.toLowerCase())
    const current = issue
      ? await tx
          .selectFrom('issue_components as r')
          .innerJoin('components as c', 'c.id', 'r.component_id')
          .select(['c.id', 'c.name'])
          .where('r.issue_id', '=', issue)
          .orderBy('r.position')
          .execute()
      : []
    const old = new Set(current.map((r) => r.id))
    const rows = ids.length
      ? await tx
          .selectFrom('components')
          .select(['id', 'name', 'lead_id', 'auto_assign', 'active'])
          .where('project_id', '=', project)
          .where('tenant_id', '=', ctx.tenant_id)
          .where(sql<boolean>`id=ANY(${ids}::uuid[])`)
          .execute()
      : []
    const directory = new Map(rows.map((r) => [r.id, r]))
    if (directory.size !== ids.length || rows.some((row) => !row.active && !old.has(row.id)))
      invalid('component_ids', 'UNAVAILABLE')
    const first = ids[0] ? directory.get(ids[0]) : undefined
    if (first?.active && first.auto_assign) lead = first.lead_id
    if (ids.length !== current.length || ids.some((id, i) => id !== current[i]?.id)) {
      changes.component_ids = ids
      if (issue) before.components = current.map((c) => c.name)
      after.components = ids.map((id) => directory.get(id)!.name)
    }
  }
  return { before, after, changes, lead }
}

export async function assignment(
  tx: Tx,
  ctx: Context,
  project: string,
  lead: string | null,
  fallback: string | null,
  level?: string | null,
) {
  for (const id of new Set([lead, fallback])) {
    if (id && (await canAssign(tx, ctx, project, id, level))) return id
  }
  return null
}

export async function saveTags(tx: Tx, ctx: Context, project: string, issue: string, tags: Tags) {
  if (tags.labels) {
    await tx.deleteFrom('issue_labels').where('issue_id', '=', issue).execute()
    if (tags.labels.length)
      await sql`INSERT INTO public.issue_labels(tenant_id,issue_id,label)
    SELECT ${ctx.tenant_id}::uuid,${issue}::uuid, label FROM unnest(${tags.labels}::text[]) AS input(label)`.execute(
        tx,
      )
  }
  if (tags.component_ids) {
    await tx.deleteFrom('issue_components').where('issue_id', '=', issue).execute()
    if (tags.component_ids.length)
      await sql`INSERT INTO public.issue_components(tenant_id,project_id,issue_id,component_id,position)
     SELECT ${ctx.tenant_id}::uuid,${project}::uuid,${issue}::uuid,component,ordinal-1
     FROM unnest(${tags.component_ids}::uuid[]) WITH ORDINALITY AS input(component,ordinal)`.execute(tx)
  }
}
