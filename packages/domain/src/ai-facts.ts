import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { AiEvidence, AiReference, AiValues } from '../../contracts/src/ai-model.js'
import type { AiField } from '../../contracts/src/ai-options.js'
import type { Context } from './context.js'
import { Problem } from './errors.js'
import { commentVisible, issueVisible } from './permissions.js'
import { hasFeature } from './features.js'
import { queueReport } from './report-flow.js'
import { selectionChanges } from './report-timelines.js'
import { sensitive } from './ai-text.js'

export type AiSource = {
  ref: string
  issue: AiReference
  level: string | null
  before: AiValues
  editable: AiField[]
}
type Facts = Omit<AiEvidence, 'ref'>
async function comments(tx: Tx, ctx: Context, id: string) {
  return tx
    .selectFrom('comments as c')
    .innerJoin('issues as i', 'i.id', 'c.issue_id')
    .where('c.issue_id', '=', id)
    .where('c.deleted_at', 'is', null)
    .where('c.visibility', '=', 'SHARED')
    .where(commentVisible(ctx))
    .where(issueVisible(ctx))
    .select(['c.id', 'c.body', 'c.updated_at', 'c.version'])
    .orderBy('c.created_at', 'desc')
    .orderBy('c.id')
    .limit(6)
    .execute()
}
async function history(tx: Tx, ctx: Context, id: string) {
  // Permit only the existence and time of a creation or workflow event.
  // Neither hidden field values, deleted text nor previous access levels are read.
  return tx
    .selectFrom('issue_changes as c')
    .innerJoin('issues as i', 'i.id', 'c.issue_id')
    .where('c.issue_id', '=', id)
    .where(issueVisible(ctx))
    .where(sql<boolean>`(c.kind='issue.created' OR c.after_data ? 'status_id')`)
    .select(['c.occurred_at', 'c.kind', 'c.issue_version'])
    .orderBy('c.issue_version', 'desc')
    .limit(6)
    .execute()
}

// Use the same P5 queue calculation on exactly the authorised selection.
// The reference instant is fixed when creating the session, not when polling.
async function metrics(tx: Tx, ctx: Context, ids: string[], asOf: Date) {
  const period = { from: 0, endExclusive: asOf.valueOf() + 1, timezone: 'UTC', days: [] }
  const rows = await selectionChanges(
    tx,
    ctx,
    {
      name: '',
      historical: false,
      unit: 'COUNT',
      contains: sql<boolean>`i.id=any(${ids}::uuid[])`,
    },
    period,
    'QUEUE',
  )
    .where(sql<boolean>`(c.kind='issue.created' OR c.after_data ? 'status_id')`)
    .select(['c.issue_id', 'c.occurred_at', 'st.category'])
    .orderBy('c.occurred_at')
    .orderBy('c.issue_version')
    .limit(10001)
    .execute()
  if (rows.length > 10000) return []
  return queueReport(
    rows.map((c) => ({ issue_id: c.issue_id, at: c.occurred_at, done: c.category === 'DONE' })),
    period,
    [],
    new Map(),
  ).items
}

export async function collectFacts(
  tx: Tx,
  ctx: Context,
  project: string,
  ids: string[],
  fields: AiField[],
  restricted: boolean,
  asOf: Date,
) {
  const rows = await tx
    .selectFrom('issues as i')
    .innerJoin('issue_types as it', 'it.id', 'i.type_id')
    .innerJoin('statuses as st', 'st.id', 'i.status_id')
    .leftJoin('issues as parent', 'parent.id', 'i.parent_id')
    .where(issueVisible(ctx))
    .where('i.project_id', '=', project)
    .where('i.id', 'in', ids)
    .select([
      'i.id',
      'i.key',
      'i.version',
      sql<string | null>`case when it.level=-1 then parent.security_level_id else i.security_level_id end`.as(
        'level',
      ),
      sql<string>`${fields.includes('SUMMARY') ? sql`i.summary` : sql`''`}`.as('summary'),
      sql<string>`${fields.includes('DESCRIPTION') ? sql`left(i.description,4001)` : sql`''`}`.as(
        'description',
      ),
      sql<string>`${fields.includes('STATUS') ? sql`st.name` : sql`''`}`.as('status'),
      sql<number | null>`${fields.includes('POINTS') ? sql`i.points::float8` : sql`null::float8`}`.as(
        'points',
      ),
      sql<string | null>`${fields.includes('DUE_DATE') ? sql`i.due_date` : sql`null::date`}`.as('due'),
    ])
    .execute()
  if (rows.length !== ids.length) throw new Problem('NOT_FOUND')
  if (!restricted && rows.some((r) => r.level)) throw new Problem('FORBIDDEN')
  const sources: AiSource[] = [],
    facts: Facts[] = []
  const warnings = new Set<string>()
  const measured =
    fields.includes('METRICS') && (await hasFeature(tx, ctx, 'REPORTS'))
      ? await metrics(tx, ctx, ids, asOf)
      : []
  for (const id of ids) {
    const row = rows.find((r) => r.id === id)!
    const version = Number(row.version),
      base = { issue_id: id, issue_key: row.key, version }
    const source: AiSource = {
      ref: 'I' + (sources.length + 1),
      level: row.level,
      issue: { id, key: row.key, version, summary: '' },
      before: {},
      editable: [],
    }
    sources.push(source)
    function add(
      field: AiField,
      value: string,
      extra: Partial<Pick<Facts, 'at' | 'comment_id' | 'version'>> = {},
    ) {
      if (!fields.includes(field)) return false
      if (value.length > 4000 || sensitive(value)) {
        warnings.add('CONTENT_OMITTED')
        return false
      }
      if (value) facts.push({ ...base, field, value, ...extra })
      return true
    }
    if (add('SUMMARY', row.summary)) {
      source.issue.summary = row.summary
      source.before.summary = row.summary
      source.editable.push('SUMMARY')
    }
    if (add('DESCRIPTION', row.description)) {
      source.before.description = row.description
      source.editable.push('DESCRIPTION')
    }
    add('STATUS', row.status)
    if (add('POINTS', String(row.points ?? ''))) {
      source.before.points = row.points
      source.editable.push('POINTS')
    }
    if (add('DUE_DATE', row.due ?? '')) {
      source.before.due_date = row.due
      source.editable.push('DUE_DATE')
    }
    if (fields.includes('SHARED_COMMENTS')) {
      for (const c of await comments(tx, ctx, id))
        add('SHARED_COMMENTS', c.body, {
          comment_id: c.id,
          version: Number(c.version),
          at: c.updated_at.toISOString(),
        })
    }
    if (fields.includes('HISTORY')) {
      for (const event of await history(tx, ctx, id))
        add('HISTORY', event.kind === 'issue.created' ? 'CREATED' : 'STATUS_CHANGED', {
          at: event.occurred_at.toISOString(),
          version: Number(event.issue_version),
        })
    }
    if (fields.includes('METRICS')) {
      const stats = measured.find((item) => item.issue_id === id)
      if (stats)
        add('METRICS', stats.state + ' ' + Math.floor(stats.seconds) + ' s', { at: asOf.toISOString() })
      else warnings.add('NO_METRICS')
    }
  }
  const evidence = facts.map((fact, index): AiEvidence => ({ ...fact, ref: 'F' + (index + 1) }))
  return { sources, evidence, warnings: [...warnings] }
}
