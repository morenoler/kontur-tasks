import type {} from '../../db/src/approval-schema.js'
import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { Approval, Vote, VoteResult } from '../../contracts/src/approvals.js'
import type { Context } from './context.js'
import { Problem, checkVersion } from './errors.js'
import { paging } from './members.js'
import { requireIssue } from './permissions.js'
import { lockIssue } from './issues.js'
import { finishVote } from './transitions.js'

function query(tx: Tx, ctx: Context, issue_id: string, readOnly: boolean) {
  return tx
    .selectFrom('approvals as a')
    .select([
      'a.id',
      'a.issue_id',
      'a.round',
      'a.version',
      'a.policy',
      'a.quorum',
      'a.state',
      'a.created_at',
      'a.closed_at',
      sql<Approval['voters']>`(
 select jsonb_agg(jsonb_build_object('user_id',v.user_id,'name',u.name,'decision',v.decision,'comment',v.comment,'voted_at',v.voted_at) order by u.name,v.user_id)
 from public.approval_voters v join public.users u on u.id=v.user_id
 where v.tenant_id=a.tenant_id and v.approval_id=a.id)`.as('voters'),
      sql<boolean>`not ${readOnly}::boolean and a.state='OPEN' and exists(
 select 1 from public.approval_voters mine where mine.tenant_id=a.tenant_id and mine.approval_id=a.id
 and mine.user_id=${ctx.user_id}::uuid and mine.decision is null)`.as('can_vote'),
    ])
    .where('a.issue_id', '=', issue_id)
}
type Result = Awaited<ReturnType<ReturnType<typeof query>['executeTakeFirstOrThrow']>>
function toApproval(row: Result): Approval {
  const { can_vote, created_at, closed_at, version, ...data } = row
  return {
    ...data,
    created_at: created_at.toISOString(),
    closed_at: closed_at?.toISOString() ?? null,
    version: Number(version),
    decisions: can_vote ? ['APPROVE', 'REJECT'] : [],
  }
}

export async function listApprovals(
  tx: Tx,
  ctx: Context,
  secret: string,
  issue_id: string,
  params: { cursor?: string; limit?: number },
) {
  const grant = await requireIssue(tx, ctx, issue_id)
  if (grant.role === 'guest') throw new Problem('FORBIDDEN')
  const page = paging(ctx, secret, 'approvals:' + issue_id, params)
  const last = page.position<number>()
  const rows = await query(tx, ctx, issue_id, !!grant.archived_at)
    .$if(last !== undefined, (q) => q.where('a.round', '<', last!))
    .orderBy('a.round', 'desc')
    .limit(page.size + 1)
    .execute()
  return page.finish(rows.map(toApproval), (a) => a.round)
}

export async function voterAccess(tx: Tx, ctx: Context, id: string) {
  const approval = await tx.selectFrom('approvals').select('issue_id').where('id', '=', id).executeTakeFirst()
  if (!approval) throw new Problem('NOT_FOUND')
  const issue = await requireIssue(tx, ctx, approval.issue_id)
  const voter = await tx
    .selectFrom('approval_voters')
    .select('id')
    .where('approval_id', '=', id)
    .where('user_id', '=', ctx.user_id)
    .executeTakeFirst()
  if (!voter || issue.role === 'guest') throw new Problem('FORBIDDEN')
  if (issue.archived_at) throw new Problem('CONFLICT')
  return issue
}

export async function castVote(
  tx: Tx,
  ctx: Context,
  id: string,
  body: Vote,
  version: number,
): Promise<VoteResult> {
  const current = await voterAccess(tx, ctx, id)
  // All writers use project -> issue -> open round. The project lock also
  // stabilizes any children_done condition on the final transition.
  const locked = await lockIssue(tx, ctx, current.id, 'project.view', Number(current.version), true)
  const issue_version = await recordVote(tx, ctx, locked, id, body, version)
  const result = await query(tx, ctx, current.id, false).where('a.id', '=', id).executeTakeFirstOrThrow()
  return { approval: toApproval(result), issue_version }
}

// Internal voters and invited portal customers use this same command.
// Each controller proves its own limited access before locking the electorate.
export async function recordVote(
  tx: Tx,
  ctx: Context,
  locked: Awaited<ReturnType<typeof lockIssue>>,
  id: string,
  body: Vote,
  version: number,
) {
  const approval = await tx
    .selectFrom('approvals')
    .select(['state', 'version'])
    .where('issue_id', '=', locked.row.id)
    .where('id', '=', id)
    .forUpdate()
    .executeTakeFirstOrThrow()
  checkVersion(approval.version, version)
  if (approval.state !== 'OPEN') throw new Problem('CONFLICT')
  const voted = await tx
    .updateTable('approval_voters')
    .set({
      decision: body.decision,
      comment: body.comment ?? null,
      voted_at: sql<Date>`clock_timestamp()`,
      version: sql<string>`version+1`,
    })
    .where('approval_id', '=', id)
    .where('user_id', '=', ctx.user_id)
    .where('decision', 'is', null)
    .returning('id')
    .executeTakeFirst()
  if (!voted) throw new Problem('CONFLICT')
  return finishVote(tx, ctx, locked, id)
}
