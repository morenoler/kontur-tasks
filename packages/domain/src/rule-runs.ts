import { randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { Instruction, RuleRunRow } from '../../db/src/rules-schema.js'
import type { Accepted } from '../../contracts/src/jobs.js'
import type { RuleRun, RuleStep } from '../../contracts/src/rules.js'
import { audit } from './audit.js'
import { activeContext, type Context } from './context.js'
import { checkVersion, Problem } from './errors.js'
import { emitEvent } from './events.js'
import { httpActionStatus } from './integration-actions.js'
import { paging } from './members.js'
import { commentVisible, issueVisible, requireIssue } from './permissions.js'
import { codeFor, executeStep, RuleLimit } from './rule-actions.js'
import { projectIds, readRule, requireRuleModules } from './rules.js'

type Query = { limit?: number; cursor?: string }
function visibleRuns(tx: Tx, ctx: Context) {
  return tx.selectFrom('rule_runs as run').selectAll('run')
    .where(sql<boolean>`(run.issue_id is null or exists(select from public.issues i
     where i.id=run.issue_id and ${issueVisible(ctx)})) and not exists(
       select from public.outbox_events source where source.id=run.event_id and source.aggregate_type='comment'
         and not exists(select from public.comments c where c.id=source.aggregate_id and ${commentVisible(ctx)}))
       and not exists(select from public.rule_projects rp where rp.tenant_id=run.tenant_id and rp.rule_id=run.rule_id
        and rp.revision=run.revision and not exists(
          select from public.project_access pa where pa.project_id=rp.project_id and pa.user_id=${ctx.user_id}::uuid
             and pa.role<>'guest' and not ('automation.manage'=any(pa.denies))
             and (pa.role='project_admin' or 'automation.manage'=any(pa.allows))
        ))`)
}

function summary(row: RuleRunRow, steps: RuleStep[] = []): RuleRun {
  const { id, rule_id, revision, state, issue_id, error_code, actions } = row
  return {
    id,
    rule_id,
    revision,
    state,
    issue_id,
    error_code,
    actions,
    steps,
    version: Number(row.version),
    started_at: row.created_at.toISOString(),
    finished_at: row.finished_at?.toISOString() ?? null,
    scheduled_at: row.scheduled_at?.toISOString() ?? null,
    missed_from: row.missed_from?.toISOString() ?? null,
  }
}
export async function listRuns(tx: Tx, ctx: Context, id: string, secret: string, query: Query) {
  await readRule(tx, ctx, id)
  const page = paging(ctx, secret, 'rule-runs/' + id, query)
  const after = page.position<{ time: string; id: string }>()
  const rows = await visibleRuns(tx, ctx)
    .where('run.rule_id', '=', id)
    .select(
      sql<string>`to_char(run.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`.as('time'),
    )
    .$if(!!after, (q) =>
      q.where(sql<boolean>`(run.created_at,run.id)<(${after!.time}::timestamptz,${after!.id}::uuid)`),
    )
    .orderBy('run.created_at', 'desc')
    .orderBy('run.id', 'desc')
    .limit(page.size + 1)
    .execute()
  const result = page.finish(rows, (row) => ({ time: row.time, id: row.id }))
  return { ...result, data: result.data.map((row) => summary(row)) }
}
export async function runAccess(tx: Tx, ctx: Context, id: string, lock = false) {
  const query = visibleRuns(tx, ctx).where('run.id', '=', id)
  const row = await (lock ? query.forUpdate('run') : query).executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  await readRule(tx, ctx, row.rule_id)
  return row
}
export async function viewRun(tx: Tx, ctx: Context, id: string) {
  const row = await runAccess(tx, ctx, id)
  const steps = await tx
    .selectFrom('rule_steps as s')
    .select(['node_id', 'kind', 'state', 'issue_id', 'detail'])
    .where('run_id', '=', id)
    .where(
      sql<boolean>`(s.issue_id is null or exists(
    select from public.issues i where i.id=s.issue_id and ${issueVisible(ctx)}))`,
    )
    .orderBy('sequence')
    .execute()
  return summary(row, steps)
}

export async function exampleAccess(tx: Tx, ctx: Context, id: string, issue_id: string, lock = false) {
  const rule = await readRule(tx, ctx, id, lock)
  await requireRuleModules(tx, ctx, rule)
  const projects = await projectIds(tx, id, rule.revision)
  const issue = await requireIssue(tx, ctx, issue_id)
  if (!projects.includes(issue.project_id) || issue.archived_at) throw new Problem('NOT_FOUND')
  const actor = await activeContext(tx, { ...ctx, user_id: rule.actor_id })
  await requireIssue(tx, actor, issue_id)
  return { rule, projects, actor, issue }
}
export async function simulate(tx: Tx, ctx: Context, id: string, issue_id: string) {
  const { rule, projects, actor, issue } = await exampleAccess(tx, ctx, id, issue_id)
  const steps: RuleStep[] = []
  const stack: Instruction[] = [{ node: rule.nodes[0]!.id, issue_id, root_id: issue_id }]
  const graph = new Map(rule.nodes.map((node) => [node.id, node]))
  const now = new Date()
  let actions = 0
  // Preview local commands under a single savepoint so later predicates see
  // earlier changes. Roll back even a successful preview. The HTTP handler is
  // validation-only, and the worker cannot see a single uncommitted event.
  await sql`SAVEPOINT rule_preview`.execute(tx)
  try {
    while (stack.length) {
      const frame = stack.shift()!
      const node = graph.get(frame.node)!
      const marker = { node_id: frame.node, issue_id: frame.issue_id, kind: node.kind }
      try {
        if (actions >= 1000 || Date.now() - now.valueOf() > 600000) throw new RuleLimit()
        const outcome = await executeStep(
          {
            tx,
            actor,
            definition: rule,
            projects,
            now,
            project_id: issue.project_id,
            event_id: null,
            preview: ctx,
          },
          frame,
          node,
          { id: randomUUID(), delivery_id: null, retry: false },
        )
        if (outcome.command) actions++
        stack.unshift(...outcome.outgoing)
        steps.push({ ...marker, state: outcome.state, detail: outcome.detail })
      } catch (error) {
        steps.push({ ...marker, state: 'FAILED', detail: codeFor(error) })
        break
      }
    }
  } finally {
    await sql`ROLLBACK TO SAVEPOINT rule_preview`.execute(tx)
    await sql`RELEASE SAVEPOINT rule_preview`.execute(tx)
  }
  return { steps }
}
async function accepted(
  tx: Tx,
  ctx: Context,
  row: RuleRunRow,
  kind: 'started' | 'retried',
): Promise<Accepted> {
  const action = 'rule.run.' + kind
  await audit(tx, ctx, {
    target_type: 'rule_run',
    target_id: row.id,
    action,
    changes: { rule_id: row.rule_id, revision: row.revision },
  })
  await emitEvent(tx, {
    tenant_id: ctx.tenant_id,
    actor_id: ctx.user_id,
    aggregate_type: 'rule_run',
    aggregate_id: row.id,
    aggregate_version: row.version,
    event_type: action,
    correlation_id: ctx.trace_id,
  })
  return { job_id: row.id, status_url: '/api/v1/tenants/' + ctx.tenant_id + '/runs/' + row.id }
}
export async function startRun(tx: Tx, ctx: Context, id: string, issue_id: string) {
  const { rule, issue } = await exampleAccess(tx, ctx, id, issue_id, true)
  if (rule.state !== 'ENABLED' || rule.trigger.event !== 'manual') throw new Problem('CONFLICT')
  const row = await tx
    .insertInto('rule_runs')
    .values({
      tenant_id: ctx.tenant_id,
      rule_id: id,
      revision: rule.revision,
      actor_id: rule.actor_id,
      initiator_id: ctx.user_id,
      project_id: issue.project_id,
      issue_id,
      ancestry: [id],
    })
    .returningAll()
    .executeTakeFirstOrThrow()
  return accepted(tx, ctx, row, 'started')
}
export async function retryRun(tx: Tx, ctx: Context, id: string, version?: number) {
  const run = await runAccess(tx, ctx, id, true)
  checkVersion(run.version, version)
  if (run.state !== 'FAILED' && run.state !== 'UNKNOWN') throw new Problem('CONFLICT')
  const revision = await tx
    .selectFrom('rule_versions')
    .select('definition')
    .where('rule_id', '=', run.rule_id)
    .where('revision', '=', run.revision)
    .executeTakeFirstOrThrow()
  await requireRuleModules(tx, ctx, revision.definition)
  const actor = await activeContext(tx, { ...ctx, user_id: run.actor_id })
  if (run.state === 'UNKNOWN') {
    const step = await tx
      .selectFrom('rule_steps')
      .select('delivery_id')
      .where('run_id', '=', id)
      .where('state', '=', 'UNKNOWN')
      .executeTakeFirst()
    if (!step?.delivery_id || (await httpActionStatus(tx, actor, step.delivery_id)).state === 'UNKNOWN')
      throw new Problem('CONFLICT')
  }
  const row = await tx
    .updateTable('rule_runs')
    .set({
      state: 'QUEUED',
      finished_at: null,
      error_code: null,
      next_at: new Date(),
      updated_at: new Date(),
      version: version! + 1,
    })
    .where('id', '=', id)
    .returningAll()
    .executeTakeFirstOrThrow()
  return accepted(tx, ctx, row, 'retried')
}
