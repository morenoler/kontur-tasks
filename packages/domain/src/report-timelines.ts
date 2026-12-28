import { customSnapshot } from './report-custom.js'
import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { ReportQuery } from '../../contracts/src/reports.js'
import type { Context } from './context.js'
import { issueVisible } from './permissions.js'
import type { Timeline, Measure, Period, Change } from './report-series.js'
import type { ReportScope } from './report-source.js'

function eligibleSprints(tx: Tx, query: ReportQuery, period: Period) {
  return tx
    .selectFrom('sprints')
    .where(query.source_type === 'SPRINT' ? 'id' : 'board_id', '=', query.source_id)
    .where('started_at', '<', new Date(period.endExclusive))
    .where((eb) => eb.or([eb('closed_at', 'is', null), eb('closed_at', '>=', new Date(period.from))]))
}

export function selectionChanges(
  tx: Tx,
  ctx: Context,
  scope: ReportScope,
  period: Period,
  report?: ReportQuery['report'],
) {
  const field = scope.unit === 'SECONDS' ? 'original_seconds' : 'points'
  const track =
    report === 'EPIC'
      ? ['parent_id']
      : report === 'RELEASE'
        ? ['fix_ids']
        : report === 'QUEUE'
          ? ['assignee_id', 'remaining_seconds']
          : []
  const fields = ['status_id', 'resolution_id', field, ...track]
  return tx
    .selectFrom('issues as i')
    .innerJoin('issue_types as it', 'it.id', 'i.type_id')
    .innerJoin('issue_changes as c', 'c.issue_id', 'i.id')
    .leftJoin('statuses as st', (j) =>
      j.on(sql<boolean>`st.id=(c.after_data->>'status_id')::uuid and st.tenant_id=c.tenant_id`),
    )
    .where(issueVisible(ctx))
    .where(scope.contains)
    .where('c.occurred_at', '<', new Date(period.endExclusive))
    .where(sql<boolean>`(c.kind='issue.created' or c.after_data ?| ${fields}::text[])`)
}

// Capture immutable event references under the caller's filters and ACL.
// The worker reads payloads later and checks every issue again. A subsequent
// estimate change, sprint close or filter edit cannot expand this selection.
export function historyIds(tx: Tx, ctx: Context, query: ReportQuery, scope: ReportScope, period: Period) {
  if (scope.historical) {
    const eligible = eligibleSprints(tx, query, period).select('id')
    const ids = tx
      .selectFrom('sprint_events as e')
      .innerJoin('issues as i', 'i.id', 'e.issue_id')
      .where('e.sprint_id', 'in', query.unit ? eligible.where('estimate_unit', '=', query.unit) : eligible)
      .where(issueVisible(ctx, 'i', false))
      .where(scope.contains)
      .select('e.id')
    return sql<string[]>`array(select id from ${ids.as('matches')})`
  }
  if (query.report === 'CUSTOM') return customSnapshot(tx, ctx, scope, period, query)
  if (query.report === 'DELIVERY') return sql<string[]>`'{}'::uuid[]`
  const ids = selectionChanges(tx, ctx, scope, period, query.report).select('c.id')
  return sql<string[]>`array(select id from ${ids.as('matches')})`
}

export async function sprintTimelines(
  tx: Tx,
  ctx: Context,
  query: ReportQuery,
  scope: ReportScope,
  period: Period,
) {
  const sprints = await eligibleSprints(tx, query, period)
    .select(['id', 'name', 'started_at', 'closed_at', 'estimate_unit'])
    .orderBy('started_at')
    .orderBy('id')
    .execute()
  const streams = new Map<string, Timeline>()
  for (const sprint of sprints) {
    if (!sprint.estimate_unit || (query.unit && sprint.estimate_unit !== query.unit)) continue
    streams.set(sprint.id, {
      id: sprint.id,
      name: sprint.name,
      start: sprint.started_at,
      finish: sprint.closed_at,
      unit: sprint.estimate_unit,
      changes: [],
    })
  }
  if (!streams.size) return []
  // Restrict at the issue row before reading any event payload. Never infer
  // the original scope from the current board filter or current issue values.
  const rows = await tx
    .selectFrom('sprint_events as e')
    .innerJoin('issues as i', 'i.id', 'e.issue_id')
    .where(issueVisible(ctx, 'i', false))
    .where(scope.contains)
    .where(sql<boolean>`e.sprint_id=any(${[...streams.keys()]}::uuid[])`)
    .select(['e.sprint_id', 'e.issue_id', 'e.after_data', 'e.occurred_at', 'e.event_type'])
    .orderBy('e.sprint_id')
    .orderBy('e.seq')
    .execute()
  for (const row of rows) {
    const state = row.after_data
    streams.get(row.sprint_id)!.changes.push({
      issue_id: row.issue_id,
      at: row.occurred_at,
      kind: row.event_type,
      value: state
        ? {
            estimate: state.estimate === null ? null : Number(state.estimate),
            done: state.category === 'DONE' && !!state.resolution_id,
          }
        : null,
    })
  }
  return [...streams.values()]
}

export async function selectionTimeline(
  tx: Tx,
  ctx: Context,
  query: ReportQuery,
  scope: ReportScope,
  period: Period,
): Promise<Timeline> {
  // Select ids and their changes in one statement. Projecting just the
  // measured fields avoids loading comments, descriptions or custom values.
  const field = scope.unit === 'SECONDS' ? 'original_seconds' : 'points'
  const rows = await selectionChanges(tx, ctx, scope, period)
    .select([
      'c.issue_id',
      'c.occurred_at',
      'st.category',
      sql<boolean>`c.after_data ? ${field}::text`.as('measured'),
      sql<number | null>`(c.after_data->>${field}::text)::float8`.as('estimate'),
      sql<
        boolean | null
      >`case when c.after_data ? 'resolution_id' then c.after_data->>'resolution_id' is not null end`.as(
        'resolved',
      ),
    ])
    .orderBy('c.occurred_at')
    .orderBy('c.issue_id')
    .orderBy('c.issue_version')
    .execute()
  const previous = new Map<string, Measure>()
  const changes: Change[] = []
  for (const row of rows) {
    const old = previous.get(row.issue_id)
    const estimate = scope.unit === 'COUNT' ? 1 : row.measured ? row.estimate : (old?.estimate ?? null)
    const done =
      row.category !== null ? row.category === 'DONE' && row.resolved !== false : (old?.done ?? false)
    const value = { done, estimate }
    const kind = !old ? 'JOIN' : old.estimate !== estimate ? 'REESTIMATE' : 'STATUS'
    previous.set(row.issue_id, value)
    changes.push({ issue_id: row.issue_id, at: row.occurred_at, kind, value })
  }
  return { id: query.source_id, name: scope.name, start: null, finish: null, unit: scope.unit, changes }
}
