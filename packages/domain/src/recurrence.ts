import { randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import type { Recurrence, RecurrenceInput } from '../../contracts/src/rules.js'
import type { Tx } from '../../db/src/index.js'
import type { RecurrenceRow } from '../../db/src/rules-schema.js'
import { audit } from './audit.js'
import { activeContext, type Context } from './context.js'
import { Problem } from './errors.js'
import { emitEvent } from './events.js'
import { copyInput } from './issue-clone.js'
import { getIssue } from './issue-read.js'
import { createIssue, lockIssue, lockProject, recordIssueChange } from './issues.js'
import { requireIssue } from './permissions.js'
import { nextRecurrence, shiftDate } from './rule-time.js'
import { dateAt } from './time.js'

const tick = sql<Date>`clock_timestamp()`
const increment = sql<string>`version+1`

async function completed(tx: Tx, row: RecurrenceRow) {
  if (row.completion_id === null) return null
  return (
    await tx
      .selectFrom('outbox_events')
      .select('occurred_at')
      .where('id', '=', row.completion_id)
      .executeTakeFirstOrThrow()
  ).occurred_at
}
function output(row: RecurrenceRow, version: string, next = row.next_at): Recurrence {
  return {
    ...row.configuration,
    paused: row.configuration.paused || !!row.error_code,
    issue_id: row.issue_id,
    version: Number(version),
    next_at: next?.toISOString() ?? null,
  }
}
export async function getRecurrence(tx: Tx, ctx: Context, id: string) {
  const grant = await requireIssue(tx, ctx, id)
  const row = await tx
    .selectFrom('issue_recurrences')
    .selectAll()
    .where('issue_id', '=', id)
    .where('active', '=', true)
    .executeTakeFirst()
  if (!row) return { recurrence: null }
  const event = await completed(tx, row)
  const next = event && !row.next_at ? nextRecurrence(row.configuration, event, event) : row.next_at
  return { recurrence: output(row, grant.version, row.error_code ? null : next) }
}

export async function authorizeRepeat(tx: Tx, ctx: Context, id: string) {
  const grant = await requireIssue(tx, ctx, id, 'issue.edit')
  if (!grant.permissions.includes('issue.create')) throw new Problem('FORBIDDEN')
}

async function change(tx: Tx, ctx: Context, id: string, action: string, before: boolean, after: boolean) {
  const row = await tx
    .updateTable('issues')
    .set({ updated_at: tick, version: increment })
    .where('id', '=', id)
    .returning(['id', 'version'])
    .executeTakeFirstOrThrow()
  await recordIssueChange(tx, ctx, row, action, { recurrence: before }, { recurrence: after })
  await audit(tx, ctx, { target_type: 'issue', target_id: id, action })
  return row.version
}
export async function setRecurrence(
  tx: Tx,
  ctx: Context,
  id: string,
  input: RecurrenceInput,
  version?: number,
  now = new Date(),
) {
  await authorizeRepeat(tx, ctx, id)
  await lockIssue(tx, ctx, id, 'issue.edit', version)
  const previous = await tx
    .selectFrom('issue_recurrences')
    .selectAll()
    .where('issue_id', '=', id)
    .forUpdate()
    .executeTakeFirst()
  const keep = previous?.active && previous.configuration.mode === input.mode
  const completion = keep ? await completed(tx, previous) : null
  const row = await tx
    .insertInto('issue_recurrences')
    .values({
      tenant_id: ctx.tenant_id,
      issue_id: id,
      current_issue_id: keep ? previous.current_issue_id : id,
      actor_id: ctx.user_id,
      configuration: input,
      completion_id: keep ? previous.completion_id : null,
      next_at: nextRecurrence(input, now, completion ?? undefined),
    })
    .onConflict((c) =>
      c.columns(['tenant_id', 'issue_id']).doUpdateSet((eb) => ({
        actor_id: ctx.user_id,
        current_issue_id: eb.ref('excluded.current_issue_id'),
        configuration: input,
        active: true,
        next_at: eb.ref('excluded.next_at'),
        completion_id: eb.ref('excluded.completion_id'),
        error_code: null,
        version: sql<string>`issue_recurrences.version+1`,
        updated_at: tick,
      })),
    )
    .returningAll()
    .executeTakeFirstOrThrow()
  const nextVersion = await change(tx, ctx, id, 'issue.recurrence.changed', !!previous?.active, true)
  return output(row, nextVersion)
}
export async function cancelRecurrence(tx: Tx, ctx: Context, id: string, version?: number) {
  await authorizeRepeat(tx, ctx, id)
  await lockIssue(tx, ctx, id, 'issue.edit', version)
  const removed = await tx
    .updateTable('issue_recurrences')
    .set({ active: false, next_at: null, completion_id: null, version: increment, updated_at: tick })
    .where('issue_id', '=', id)
    .where('active', '=', true)
    .returning('id')
    .executeTakeFirst()
  if (!removed) throw new Problem('NOT_FOUND')
  await change(tx, ctx, id, 'issue.recurrence.cancelled', true, false)
}

async function copyTree(
  tx: Tx,
  ctx: Context,
  sourceId: string,
  config: RecurrenceInput,
  scheduled: Date,
  parent?: string,
): Promise<string> {
  const source = await getIssue(tx, ctx, { id: sourceId })
  const base = await copyInput(tx, ctx, source, source.summary, parent ?? source.parent_id)
  const to = dateAt(scheduled.toISOString(), config.time_zone)
  const adjust = (value: string | null) =>
    config.shift_dates ? shiftDate(value, config.anchor_date, to) : value
  const created = await createIssue(tx, ctx, source.project_id, {
    ...base,
    start_date: adjust(source.start_date),
    due_date: adjust(source.due_date),
    points: source.points,
    original_seconds: source.original_seconds,
    remaining_seconds: source.original_seconds,
    labels: source.labels,
    component_ids: source.components.map((c) => c.id),
    ...(source.assignee_id &&
      source.permissions.includes('issue.assign') && { assignee_id: source.assignee_id }),
  })
  if (config.include_children) {
    for (const child of source.children) await copyTree(tx, ctx, child.id, config, scheduled, created.id)
  }
  return created.id
}

async function advance(tx: Tx, ctx: Context, row: RecurrenceRow, now: Date) {
  const config = row.configuration
  const completion = await completed(tx, row)
  const scheduled = row.next_at ?? nextRecurrence(config, now, completion ?? undefined)
  if (!scheduled || scheduled > now) {
    await tx
      .updateTable('issue_recurrences')
      .set({
        next_at: scheduled,
        completion_id: scheduled ? row.completion_id : null,
        updated_at: tick,
        version: increment,
      })
      .where('id', '=', row.id)
      .execute()
    return
  }
  const createdBefore = await tx
    .selectFrom('rule_occurrences')
    .select('issue_id')
    .where('recurrence_id', '=', row.id)
    .where('scheduled_at', '=', scheduled)
    .executeTakeFirst()
  const issue_id = createdBefore?.issue_id ?? (await copyTree(tx, ctx, row.issue_id, config, scheduled))
  if (!createdBefore) {
    await tx
      .insertInto('rule_occurrences')
      .values({
        tenant_id: ctx.tenant_id,
        recurrence_id: row.id,
        scheduled_at: scheduled,
        completion_id: row.completion_id,
        issue_id,
      })
      .execute()
    await audit(tx, ctx, {
      target_type: 'issue',
      target_id: issue_id,
      action: 'issue.repeated',
      changes: { source_id: row.issue_id },
    })
    await emitEvent(tx, {
      tenant_id: ctx.tenant_id,
      actor_id: ctx.user_id,
      aggregate_type: 'recurrence',
      aggregate_id: row.id,
      aggregate_version: row.version,
      event_type: 'recurrence.created',
      correlation_id: ctx.trace_id,
      payload: { issue_id },
    })
  }
  await tx
    .updateTable('issue_recurrences')
    .set({
      next_at: nextRecurrence(config, now),
      completion_id: null,
      current_issue_id: issue_id,
      updated_at: tick,
      version: increment,
    })
    .where('id', '=', row.id)
    .execute()
}

// Establish the normal project → issue → recurrence lock order before the
// worker claims a series. A concurrent pause or completion wins atomically.
function due(tx: Tx, now: Date) {
  return tx
    .selectFrom('issue_recurrences as ar')
    .where('ar.active', '=', true)
    .where(sql<boolean>`public.module_enabled(ar.tenant_id,'AUTOMATION')`)
    .where('ar.error_code', 'is', null).where(sql<boolean>`ar.configuration->>'paused'='false' and
        (ar.next_at<=${now} or (ar.completion_id is not null and ar.next_at is null))`)
}
export async function repeatOne(tx: Tx, tenant_id: string, now: Date) {
  const pending = await due(tx, now)
    .innerJoin('issues as i', 'i.id', 'ar.issue_id')
    .select(['ar.id', 'ar.actor_id', 'ar.version', 'ar.issue_id', 'i.project_id'])
    .orderBy('ar.next_at')
    .orderBy('ar.id')
    .limit(1)
    .executeTakeFirst()
  if (!pending) return false
  const subject = { tenant_id, user_id: pending.actor_id, trace_id: randomUUID() }
  await sql`savepoint repeat_one`.execute(tx)
  try {
    const actor = await activeContext(tx, subject)
    await lockProject(tx, actor, pending.project_id, true)
    await authorizeRepeat(tx, actor, pending.issue_id)
    const row = await due(tx, now)
      .selectAll('ar')
      .where('ar.id', '=', pending.id)
      .where('ar.version', '=', pending.version)
      .forUpdate('ar')
      .skipLocked()
      .executeTakeFirst()
    if (row) await advance(tx, actor, row, now)
    await sql`release savepoint repeat_one`.execute(tx)
    return !!row
  } catch (error) {
    if (!(error instanceof Problem)) throw error
    await sql`rollback to savepoint repeat_one`.execute(tx)
    const paused = await tx
      .updateTable('issue_recurrences')
      .set({
        error_code: error.code,
        next_at: null,
        version: increment,
        updated_at: tick,
      })
      .where('id', '=', pending.id)
      .where('version', '=', pending.version)
      .returning('id')
      .executeTakeFirst()
    if (paused)
      await audit(tx, subject, {
        target_type: 'issue',
        target_id: pending.issue_id,
        action: 'recurrence.paused',
        outcome: 'ERROR',
        changes: { code: error.code },
      })
    return !!paused
  }
}
