import { sql, type RawBuilder } from 'kysely'
import type { IssueDetail } from '../../contracts/src/types.js'
import type { Tx } from '../../db/src/index.js'
import type { Context } from './context.js'
import { invalid } from './errors.js'
import { commentVisible, internalGrant, issueVisible } from './permissions.js'
import { customKey } from './rule-model.js'

// В событии остаются лишь ссылки на источники. Значения переменных,
// шаблон и получатель не нужны для повторной проверки прав.
export class RuleSources {
  private readonly sources = new Map<string, Set<string>>()
  private include(id: string) {
    const fields = this.sources.get(id) ?? new Set<string>()
    this.sources.set(id, fields)
    return fields
  }
  read(issue: IssueDetail | null, field?: string) {
    if (!issue) return
    const fields = this.include(issue.id)
    if (field && customKey(field)) fields.add(field.slice(3))
    if (field === 'children') for (const child of issue.children) this.include(child.id)
    if (field === 'links') for (const link of issue.links) this.include(link.issue.id)
  }
  entries() {
    return [...this.sources].map(([issue_id, fields]) => ({ issue_id, fields: [...fields] }))
  }
}

// Выбираем сначала наиболее специфичный контекст, затем проверяем экран.
// Это тот же порядок, что у fieldRules для операции VIEW.
function sourcesVisible(ctx: Context, sources: RawBuilder<unknown>, user: RawBuilder<unknown>) {
  return sql<boolean>`NOT EXISTS (
    SELECT FROM jsonb_to_recordset(${sources}) dep(issue_id uuid, fields uuid[])
    WHERE NOT EXISTS (
      SELECT FROM public.issues src WHERE src.id=dep.issue_id
      AND ${issueVisible(ctx, 'src', true, user)}
      AND NOT EXISTS (
        SELECT FROM unnest(dep.fields) requested(id) WHERE NOT EXISTS (
          SELECT FROM public.custom_fields f
          JOIN public.project_access reader ON reader.tenant_id=f.tenant_id
            AND reader.user_id=${user} AND reader.project_id=src.project_id
          JOIN LATERAL (
            SELECT c.id FROM public.field_contexts c
            WHERE c.tenant_id=f.tenant_id AND c.field_id=f.id
              AND (c.project_id IS NULL OR c.project_id=src.project_id)
              AND (c.type_id IS NULL OR c.type_id=src.type_id)
            ORDER BY num_nonnulls(c.project_id,c.type_id) DESC, c.id LIMIT 1
          ) chosen ON true
          JOIN public.screen_fields screen ON screen.tenant_id=f.tenant_id
            AND screen.context_id=chosen.id AND screen.operation='VIEW'
          WHERE f.id=requested.id AND f.tenant_id=src.tenant_id AND f.active
            AND (f.project_id IS NULL OR f.project_id=src.project_id)
            AND reader.roles && f.read_roles
        )
      )
    )
  )`
}

export function ruleMessageVisible(ctx: Context) {
  return sql<boolean>`(n.message IS NULL OR EXISTS (
    SELECT FROM public.outbox_events notice
      LEFT JOIN public.outbox_events cause
        ON cause.tenant_id=notice.tenant_id AND cause.id=notice.causation_id
    WHERE notice.tenant_id=n.tenant_id AND notice.id=n.event_id
      AND notice.event_type='rule.notified'
      AND jsonb_array_length(notice.payload->'rule_sources')>0
      AND ${sourcesVisible(ctx, sql`notice.payload->'rule_sources'`, sql`n.user_id`)}
      AND (cause.aggregate_type IS DISTINCT FROM 'comment' OR EXISTS (
        SELECT FROM public.comments origin WHERE origin.tenant_id=notice.tenant_id
          AND origin.id=cause.aggregate_id AND origin.deleted_at IS NULL
          AND ${commentVisible(ctx, 'origin')}
      ))
  ))`
}

// Запись результата в карточку или комментарий превращает текст в
// постоянные данные. До фиксации проверяем читателей назначения.
export async function assertPublication(
  tx: Tx,
  ctx: Context,
  target: string,
  sources: RuleSources,
  internal = false,
) {
  const relevant = sources.entries().filter((s) => s.issue_id !== target || s.fields.length)
  if (!relevant.length) return
  const audience = sql`audience.user_id`
  const denied = await sql`SELECT FROM public.issues dest
    JOIN public.project_access audience ON audience.tenant_id=dest.tenant_id AND audience.project_id=dest.project_id
    WHERE dest.id=${target}::uuid AND ${issueVisible(ctx, 'dest', true, audience)}
      ${internal ? sql`AND ${internalGrant('audience')}` : sql``}
      AND NOT (${sourcesVisible(ctx, sql`${JSON.stringify(relevant)}::jsonb`, audience)})
    LIMIT 1`.execute(tx)
  if (denied.rows.length) invalid('variable', 'FIELD_UNAVAILABLE')
}
