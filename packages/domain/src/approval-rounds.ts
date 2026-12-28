import type {} from '../../db/src/approval-schema.js'
import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { Approval } from '../../contracts/src/approvals.js'
import type { Context } from './context.js'
import { issueVisible } from './permissions.js'
import { emitEvent } from './events.js'
import { invalid, Problem } from './errors.js'
import { audit } from './audit.js'

// A named portal voter receives only a decision card for this brand.
// Keep upgrades and old restoration fixtures independent of M5 tables.
async function portalVoter(tx: Tx) {
  const installed = (
    await sql<{
      enabled: boolean
    }>`select to_regclass('public.service_requests') is not null as enabled`.execute(tx)
  ).rows[0]!.enabled
  if (!installed) return sql<boolean>`FALSE`
  return sql<boolean>`EXISTS(
 SELECT FROM public.service_requests sr
 JOIN public.portals p ON p.tenant_id=sr.tenant_id AND p.id=sr.portal_id AND p.enabled
 JOIN public.customer_profiles cp ON cp.tenant_id=p.tenant_id AND cp.brand_id=p.brand_id AND cp.active
 JOIN public.memberships m ON m.tenant_id=cp.tenant_id AND m.user_id=cp.user_id AND m.state='ACTIVE' AND m.role<>'guest'
 JOIN public.users u ON u.id=cp.user_id AND u.state='ACTIVE' AND u.email_verified_at IS NOT NULL
 WHERE sr.tenant_id=i.tenant_id AND sr.issue_id=i.id AND cp.user_id=v.user_id
 AND public.module_enabled(i.tenant_id,'SERVICE'))`
}
type Scope = { issue: string } | { workflow: string }
// Bulk publication must not issue one command per migrated issue. Voters
// are frozen at entry. The entire transaction fails on an inaccessible
// recipient rather than silently lowering the threshold.
export async function startApprovals(tx: Tx, ctx: Context, scope: Scope) {
  const portal = await portalVoter(tx)
  const target =
    'issue' in scope ? sql`i.id=${scope.issue}::uuid` : sql`i.workflow_version_id=${scope.workflow}::uuid`
  const result = await sql<{ invalid: boolean }>`
 with pending as materialized (
   select i.tenant_id,i.id as issue_id,r.id as rule_id,r.policy,r.quorum,r.voters_source,
     coalesce((select max(a.round) from public.approvals a where a.tenant_id=i.tenant_id and a.issue_id=i.id),0)+1 as next_round,
     exists(select 1 from unnest(r.voters_source) v(user_id)
       where not ${portal} AND not ${issueVisible(ctx, 'i', false, sql`v.user_id`)}) as invalid
   from public.issues i
   join public.approval_rules r on r.tenant_id=i.tenant_id and r.workflow_version_id=i.workflow_version_id and r.status_id=i.status_id
   where i.tenant_id=${ctx.tenant_id}::uuid and ${target} and i.deleted_at is null
   and not exists(select 1 from public.approvals a where a.tenant_id=i.tenant_id and a.issue_id=i.id and a.state='OPEN')
 ), started as (
   insert into public.approvals(tenant_id,rule_id,issue_id,policy,quorum,round)
   select tenant_id,rule_id,issue_id,policy,quorum,next_round from pending where not invalid
   returning tenant_id,id,version,issue_id,rule_id
 ), electorate as (
   insert into public.approval_voters(tenant_id,approval_id,user_id)
   select a.tenant_id,a.id,v.user_id from started a join pending p on p.issue_id=a.issue_id
   cross join lateral unnest(p.voters_source) v(user_id)
 ), events as (
   insert into public.outbox_events(tenant_id,aggregate_type,aggregate_id,aggregate_version,actor_id,correlation_id,event_type,payload)
   select tenant_id,'approval',id,version,${ctx.user_id}::uuid,${ctx.trace_id}::uuid,
          'approval.opened',jsonb_build_object('issue_id',issue_id) from started
   returning id,tenant_id
 ), queued as (
   insert into public.deliveries(tenant_id,event_id,consumer)
   select tenant_id,id,consumer from events cross join (values ('journal'),('approval-notice')) as c(consumer)
 )
 select exists(select from pending where invalid) as invalid`.execute(tx)
  if (result.rows[0]!.invalid) invalid('approval.voters', 'VOTER_UNAVAILABLE')
}

type Issue = { id: string; workflow_version_id: string; status_id: string }
// The list and the write path consider current level visibility, including
// the inherited parent level. Do not disclose who lost access to a voter.
export async function blockedApprovals(tx: Tx, ctx: Context, issue: Issue) {
  const portal = await portalVoter(tx)
  const result = await sql<{ status_id: string }>`
 select r.status_id from public.approval_rules r join public.issues i on i.id=${issue.id}::uuid and i.tenant_id=r.tenant_id
 where r.workflow_version_id=${issue.workflow_version_id}::uuid and r.tenant_id=${ctx.tenant_id}::uuid
 and exists(select from unnest(r.voters_source) v(user_id) where not ${portal} AND not ${issueVisible(ctx, 'i', true, sql`v.user_id`)})`.execute(
    tx,
  )
  return new Set(result.rows.map((r) => r.status_id))
}

// Decision arcs are never ordinary transitions, including for administrators.
// After a compatible republication, use the fresh ids of the same outcomes.
// The original rule and electorate remain attached to the round for audit.
export async function gate(tx: Tx, issue: Issue) {
  return tx
    .selectFrom('approval_rules as r')
    .leftJoin('approvals as a', (join) => join.on('a.issue_id', '=', issue.id).on('a.state', '=', 'OPEN'))
    .select([
      'r.approve_transition_id',
      'r.reject_transition_id',
      'r.approve_resolution_id',
      'r.reject_resolution_id',
      'r.cancel_transition_ids',
      'a.id as approval_id',
    ])
    .where('r.status_id', '=', issue.status_id)
    .where('r.workflow_version_id', '=', issue.workflow_version_id)
    .executeTakeFirst()
}
export type Gate = NonNullable<Awaited<ReturnType<typeof gate>>>

export async function recordDecision(tx: Tx, ctx: Context, id: string, state: Approval['state']) {
  const row = await tx
    .updateTable('approvals')
    .where('id', '=', id)
    .where('state', '=', 'OPEN')
    .set({
      state,
      version: sql<string>`version+1`,
      updated_at: sql<Date>`clock_timestamp()`,
      ...(state !== 'OPEN' && { closed_at: sql<Date>`clock_timestamp()` }),
    })
    .returning(['id', 'issue_id', 'version', 'round'])
    .executeTakeFirst()
  if (!row) throw new Problem('CONFLICT')
  const payload = { state, issue_id: row.issue_id, round: row.round }
  await emitEvent(tx, {
    tenant_id: ctx.tenant_id,
    actor_id: ctx.user_id,
    aggregate_type: 'approval',
    aggregate_id: id,
    aggregate_version: row.version,
    event_type: state === 'CANCELLED' ? 'approval.cancelled' : 'approval.voted',
    correlation_id: ctx.trace_id,
    payload,
  })
  await audit(tx, ctx, {
    target_type: 'approval',
    target_id: id,
    action: state === 'CANCELLED' ? 'approval.cancelled' : 'approval.voted',
    changes: payload,
  })
}

export async function cancelRound(tx: Tx, ctx: Context, rule: Gate | undefined, transition_id: string) {
  if (!rule) return
  if (!rule.approval_id || !rule.cancel_transition_ids.includes(transition_id)) throw new Problem('FORBIDDEN')
  await recordDecision(tx, ctx, rule.approval_id, 'CANCELLED')
}
