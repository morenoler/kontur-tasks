import { sql, type Selectable } from 'kysely'
import type { DB, Tx } from '../../db/src/index.js'
import type { WorklogRow } from '../../db/src/worklog-schema.js'
import type { NewWorklog, ChangeWorklog, RemoveWorklog } from '../../contracts/src/worklogs.js'
import type { Context } from './context.js'
import { checkVersion, invalid, Problem } from './errors.js'
import { lockAccessibleIssue, lockIssue, recordIssueChange } from './issues.js'
import { paging } from './members.js'
import { issueVisible, requireIssue } from './permissions.js'

const now = sql<Date>`clock_timestamp()`
type Issue = Selectable<DB['issues']>
const action = (author: string, ctx: Context) => (author === ctx.user_id ? 'worklog.own' : 'worklog.any')
function present(row: WorklogRow, name: string, can_edit: boolean) {
  return {
    id: row.id,
    issue_id: row.issue_id,
    version: Number(row.version),
    author: { id: row.author_id, name },
    can_edit,
    started_at: row.started_at.toISOString(),
    seconds: Number(row.seconds),
    note: row.note,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  }
}

export async function listWorklogs(
  tx: Tx,
  ctx: Context,
  secret: string,
  issue: string,
  query: { limit?: number; cursor?: string },
) {
  const { permissions } = await requireIssue(tx, ctx, issue)
  const page = paging(ctx, secret, 'worklogs/' + issue, query)
  const last = page.position<{ at: string; id: string }>()
  let rows = tx
    .selectFrom('worklogs as w')
    .innerJoin('issues as i', 'i.id', 'w.issue_id')
    .innerJoin('users as author', 'author.id', 'w.author_id')
    .selectAll('w')
    .select('author.name')
    .where('w.tenant_id', '=', ctx.tenant_id)
    .where('w.issue_id', '=', issue)
    .where('w.deleted_at', 'is', null)
    .where(issueVisible(ctx, 'i', false))
  if (last) rows = rows.where(sql<boolean>`(w.started_at,w.id)<(${last.at}::timestamptz,${last.id}::uuid)`)
  const result = await rows
    .orderBy('w.started_at', 'desc')
    .orderBy('w.id', 'desc')
    .limit(page.size + 1)
    .execute()
  return page.finish(
    result.map((row) => present(row, row.name, permissions.includes(action(row.author_id, ctx)))),
    (row) => ({ at: row.started_at, id: row.id }),
  )
}

export async function authorizeWorklog(tx: Tx, ctx: Context, id: string) {
  // Keep tombstones addressable for exact idempotent retries, always under
  // the current issue ACL and the original author's permission boundary.
  const ref = await tx
    .selectFrom('worklogs')
    .select(['author_id', 'issue_id'])
    .where('id', '=', id)
    .executeTakeFirst()
  if (!ref) throw new Problem('NOT_FOUND')
  const required = action(ref.author_id, ctx)
  await requireIssue(tx, ctx, ref.issue_id, required)
  return { issue: ref.issue_id, required }
}

async function totals(
  tx: Tx,
  ctx: Context,
  issue: Issue,
  row: WorklogRow,
  old: number,
  change: NewWorklog | ChangeWorklog | RemoveWorklog,
) {
  // Called under the issue lock. Recompute from live rows after every change.
  const { total } = await tx
    .selectFrom('worklogs')
    .select(sql<string>`coalesce(sum(seconds),0)::text`.as('total'))
    .where('tenant_id', '=', ctx.tenant_id)
    .where('issue_id', '=', issue.id)
    .where('deleted_at', 'is', null)
    .executeTakeFirstOrThrow()
  const spent_seconds = Number(total)
  const delta = (row.deleted_at ? 0 : Number(row.seconds)) - old
  const before = issue.remaining_seconds === null ? null : Number(issue.remaining_seconds)
  const remaining_seconds =
    change.remaining_mode === 'SET'
      ? Number(change.remaining_seconds)
      : change.remaining_mode === 'AUTO' && before !== null
        ? Math.max(0, before - delta)
        : before
  if (!Number.isSafeInteger(spent_seconds)) invalid('seconds', 'OUT_OF_RANGE')
  if (remaining_seconds !== null && !Number.isSafeInteger(remaining_seconds))
    invalid('remaining_seconds', 'OUT_OF_RANGE')
  const updated = await tx
    .updateTable('issues')
    .set({ remaining_seconds, version: sql<string>`version+1`, updated_at: now })
    .where('id', '=', issue.id)
    .returning(['id', 'version'])
    .executeTakeFirstOrThrow()
  const operation = row.deleted_at ? 'removed' : old ? 'edited' : 'added'
  await recordIssueChange(
    tx,
    ctx,
    updated,
    'issue.worklogged',
    { spent_seconds: spent_seconds - delta, remaining_seconds: before },
    { spent_seconds, remaining_seconds },
    { worklog_id: row.id, operation, remaining_mode: change.remaining_mode },
  )
  const result = { issue_version: Number(updated.version), spent_seconds, remaining_seconds }
  if (row.deleted_at)
    return { id: row.id, version: Number(row.version), deleted_at: row.deleted_at.toISOString(), ...result }
  const { name } = await tx
    .selectFrom('users')
    .select('name')
    .where('id', '=', row.author_id)
    .executeTakeFirstOrThrow()
  return { ...present(row, name, true), ...result }
}

export async function createWorklog(tx: Tx, ctx: Context, id: string, body: NewWorklog, version?: number) {
  const { row } = await lockIssue(tx, ctx, id, 'worklog.own', version)
  const entry = await tx
    .insertInto('worklogs')
    .values({
      tenant_id: ctx.tenant_id,
      issue_id: id,
      author_id: ctx.user_id,
      started_at: new Date(body.started_at),
      seconds: body.seconds,
      note: body.note || null,
    })
    .returningAll()
    .executeTakeFirstOrThrow()
  return totals(tx, ctx, row, entry, 0, body)
}

export async function modifyWorklog(
  tx: Tx,
  ctx: Context,
  id: string,
  change: { edit: ChangeWorklog } | { remove: RemoveWorklog },
  version?: number,
) {
  const { issue, required } = await authorizeWorklog(tx, ctx, id)
  const { row } = await lockAccessibleIssue(tx, ctx, issue, required)
  const current = await tx
    .selectFrom('worklogs')
    .selectAll()
    .where('id', '=', id)
    .where('issue_id', '=', issue)
    .where('deleted_at', 'is', null)
    .forUpdate()
    .executeTakeFirst()
  if (!current || action(current.author_id, ctx) !== required) throw new Problem('NOT_FOUND')
  checkVersion(current.version, version)
  const fields =
    'edit' in change
      ? {
          started_at: change.edit.started_at ? new Date(change.edit.started_at) : current.started_at,
          seconds: change.edit.seconds ?? Number(current.seconds),
          note: change.edit.note === undefined ? current.note : change.edit.note || null,
        }
      : { deleted_at: now, note: null }
  const entry = await tx
    .updateTable('worklogs')
    .set({ ...fields, updated_at: now, version: sql<string>`version+1` })
    .where('id', '=', id)
    .returningAll()
    .executeTakeFirstOrThrow()
  return totals(tx, ctx, row, entry, Number(current.seconds), 'edit' in change ? change.edit : change.remove)
}
