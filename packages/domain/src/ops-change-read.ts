import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { ChangeWindowRow } from '../../db/src/ops-change-schema.js'
import type {
  ChangeVoter,
  ChangeSummary,
  ChangeQuery,
  ChangeHistory,
  OpsChange,
} from '../../contracts/src/ops-changes.js'
import { requiredApprovals } from '../../contracts/src/ops-change-options.js'
import type { Context } from './context.js'
import { paging } from './members.js'
import { Problem } from './errors.js'
import { issueVisible } from './permissions.js'
import { requireOpsService, respondersIn } from './ops-services.js'

function votes(alias: 'c' | 'r') {
  const source = sql.id(alias)
  const id = alias === 'c' ? sql`c.id` : sql`r.change_id`
  return sql<ChangeVoter[]>`coalesce((
    select jsonb_agg(jsonb_build_object(
      'user_id',v.user_id,'name',reviewer.name,'decision',v.decision,
      'comment',v.comment,'voted_at',v.voted_at) order by reviewer.name,v.user_id)
    from public.change_voters v join public.users reviewer on reviewer.id=v.user_id
    where v.tenant_id=${source}.tenant_id and v.change_id=${id} and v.round=${source}.round
  ),'[]'::jsonb)`.as('voters')
}

function changes(tx: Tx, actor: Context) {
  return tx
    .selectFrom('change_windows as c')
    .innerJoin('issues as i', 'i.id', 'c.issue_id')
    .innerJoin('issue_types as it', 'it.id', 'i.type_id')
    .innerJoin('statuses as s', 's.id', 'i.status_id')
    .innerJoin('users as author', 'author.id', 'c.author_id')
    .innerJoin('project_access as access', (j) =>
      j.onRef('access.project_id', '=', 'c.project_id').on('access.user_id', '=', actor.user_id),
    )
    .where('it.code', '=', 'CHANGE')
    .where(issueVisible(actor))
    .selectAll('c')
    .select([
      'i.key',
      'i.summary',
      'author.name as author_name',
      's.code as status',
      votes('c'),
      sql<boolean>`access.role<>'guest' and 'incident.respond'=any(access.allows)
      and not (access.denies && array['incident.respond','project.view']::text[])`.as('can_respond'),
    ])
}
export type ChangeRecord = Awaited<ReturnType<ReturnType<typeof changes>['executeTakeFirstOrThrow']>>
type Access = 'read' | 'respond'
type Lock = 'none' | 'share' | 'update'
export async function readChange(
  tx: Tx,
  actor: Context,
  id: string,
  action: Access = 'read',
  lock: Lock = 'none',
) {
  const q = changes(tx, actor).where('c.id', '=', id)
  const row = await (
    lock === 'share' ? q.forShare('c') : lock === 'update' ? q.forUpdate('c') : q
  ).executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  await requireOpsService(tx, actor, row.service_id, action)
  return row
}

export async function currentApprovers(
  tx: Tx,
  actor: Context,
  row: Pick<ChangeWindowRow, 'issue_id' | 'project_id'>,
  ids: string[],
) {
  if (!ids.length) return new Set<string>()
  const rows = await respondersIn(tx, row.project_id)
    .where('u.id', 'in', ids)
    .where(
      sql<boolean>`exists(select from public.issues target where target.id=${row.issue_id}::uuid and ${issueVisible(actor, 'target', true, sql`u.id`)})`,
    )
    .execute()
  return new Set(rows.map((item) => item.id))
}

function summary(actor: Context, row: ChangeRecord): ChangeSummary {
  const {
    id,
    issue_id,
    key,
    project_id,
    service_id,
    summary,
    environment,
    artifact_ref,
    start_at,
    end_at,
    round,
    risk,
    state,
    voters,
  } = row
  return {
    id,
    issue_id,
    key,
    project_id,
    service_id,
    summary,
    environment,
    artifact_ref,
    risk,
    round,
    state,
    version: Number(row.version),
    author: { id: row.author_id, name: row.author_name },
    start_at: start_at.toISOString(),
    end_at: end_at.toISOString(),
    approvals: voters.filter((v) => v.decision === 'APPROVE').length,
    required: requiredApprovals(risk),
    can_vote:
      row.can_respond &&
      state === 'PENDING' &&
      row.status === 'CHANGE_REVIEW' &&
      row.author_id !== actor.user_id &&
      voters.some((v) => v.user_id === actor.user_id && v.decision === null),
  }
}
export async function getChange(tx: Tx, actor: Context, id: string): Promise<OpsChange> {
  const row = await readChange(tx, actor, id)
  const { verification_plan, rollback_plan, voters, run_id, started_at, finished_at, result, updated_at } =
    row
  return {
    ...summary(actor, row),
    verification_plan,
    rollback_plan,
    voters,
    run_id,
    result,
    updated_at: updated_at.toISOString(),
    started_at: started_at?.toISOString() ?? null,
    finished_at: finished_at?.toISOString() ?? null,
    can_edit:
      row.can_respond &&
      row.author_id === actor.user_id &&
      ['PENDING', 'REJECTED', 'RESERVED'].includes(row.state),
    can_execute: row.can_respond && ['RESERVED', 'RUNNING'].includes(row.state),
  }
}
export async function listChanges(tx: Tx, actor: Context, secret: string, query: ChangeQuery) {
  await requireOpsService(tx, actor, query.service_id)
  const page = paging(actor, secret, 'opsChange.list', query)
  const after = page.position<string>()
  let rows = changes(tx, actor).where('c.service_id', '=', query.service_id)
  if (query.state) rows = rows.where('c.state', '=', query.state)
  if (after) rows = rows.where('c.id', '>', after)
  const result = await rows
    .orderBy('c.id')
    .limit(page.size + 1)
    .execute()
  return page.finish(
    result.map((row) => summary(actor, row)),
    (row) => row.id,
  )
}
export async function changeHistory(
  tx: Tx,
  actor: Context,
  secret: string,
  id: string,
  query: { cursor?: string; limit?: number },
) {
  await readChange(tx, actor, id)
  const page = paging(actor, secret, 'opsChange.history/' + id, query),
    after = page.position<number>()
  let rows = tx
    .selectFrom('change_rounds as r')
    .select(['r.round', 'r.parameters', 'r.created_at', votes('r')])
    .where('r.change_id', '=', id)
  if (after) rows = rows.where('r.round', '<', after)
  const result = await rows
    .orderBy('r.round', 'desc')
    .limit(page.size + 1)
    .execute()
  return page.finish(
    result.map((row): ChangeHistory => ({
      ...row.parameters,
      round: row.round,
      voters: row.voters,
      created_at: row.created_at.toISOString(),
    })),
    (row) => row.round,
  )
}
