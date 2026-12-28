import { randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import { listActiveTenantIds, withTenant, type Db, type Tx } from '../../db/src/index.js'
import type {} from '../../db/src/service-schema.js'
import { slaMetrics } from '../../contracts/src/service-queue-options.js'
import type { SlaHistory } from '../../contracts/src/service-queues.js'
import type { Context } from './context.js'
import { Problem } from './errors.js'
import { hasFeature } from './features.js'
import { agentRequest, requireServiceAgent } from './service-access.js'
import { activeSlaRules, acceptsEvent, selectPolicy, type ServiceEvent, type SlaRule } from './sla-policy.js'
import { cycles, readCycles, startCycle, updateCycle } from './sla-cycles.js'

function serviceRequests(tx: Tx) {
  return tx
    .selectFrom('service_requests as r')
    .innerJoin('issues as i', 'i.id', 'r.issue_id')
    .innerJoin('statuses as s', 's.id', 'i.status_id')
    .select([
      'r.id',
      'r.created_at',
      'r.project_id',
      'r.issue_id',
      'r.request_type_id',
      'r.channel',
      'i.priority_id',
      'i.status_id',
      's.category',
    ])
    .forUpdate('r')
}

type Request = Awaited<ReturnType<ReturnType<typeof serviceRequests>['executeTakeFirstOrThrow']>>
async function processEvent(
  tx: Tx,
  actor: Context,
  request: Request,
  kind: ServiceEvent['kind'],
  previous?: string,
  instant?: Date,
) {
  const event: ServiceEvent = { kind, status_id: request.status_id, category: request.category, previous }
  const active = await cycles(tx)
    .where('c.request_id', '=', request.id)
    .where('c.finished_at', 'is', null)
    .orderBy('c.metric')
    .forUpdate('c')
    .execute()
  const at = instant ?? new Date()
  const counts = await tx
    .selectFrom('sla_cycles')
    .where('request_id', '=', request.id)
    .select(['metric', sql<number>`max(cycle_no)`.as('last')])
    .groupBy('metric')
    .execute()
  let rules: SlaRule[] | undefined
  for (const metric of slaMetrics) {
    const current = active.find((item) => item.metric === metric)
    if (current) {
      const completed = acceptsEvent(current.policy.finish, event)
      const paused = current.policy.pause_status_ids.includes(event.status_id)
      const state = completed ? 'COMPLETED' : paused ? 'PAUSED' : 'RUNNING'
      if (current.state !== state || (current.next_check_at && current.next_check_at <= at))
        await updateCycle(tx, actor, current, state, at)
      continue
    }
    const last = counts.find((item) => item.metric === metric)?.last ?? 0
    if (last && (kind === 'CREATED' || metric === 'FIRST_RESPONSE')) continue
    rules ??= await activeSlaRules(tx, actor.tenant_id, request.project_id)
    const rule = selectPolicy(rules, metric, request)
    if (acceptsEvent(rule.definition.start, event)) await startCycle(tx, actor, request, rule, last + 1, at)
  }
}

export async function startServiceCycles(tx: Tx, actor: Context, requestId: string) {
  const request = await serviceRequests(tx).where('r.id', '=', requestId).executeTakeFirstOrThrow()
  await processEvent(tx, actor, request, 'CREATED', undefined, request.created_at)
}

// Только публичный ответ человека-агента считается первым ответом. Комментарий
// клиента или робота не завершает цикл и не требует изменения прав автора.
export async function serviceAgentReplied(tx: Tx, actor: Context, requestId: string, instant?: Date) {
  const request = await serviceRequests(tx).where('r.id', '=', requestId).executeTakeFirstOrThrow()
  const human = await tx
    .selectFrom('users')
    .select('id')
    .where('id', '=', actor.user_id)
    .where(
      sql<boolean>`NOT (rule_service OR form_service)
      AND nullif(current_setting('app.rule_run_id',true),'') is null`,
    )
    .executeTakeFirst()
  if (!human) return
  try {
    await requireServiceAgent(tx, actor, request.project_id, request.issue_id)
  } catch (error) {
    if (error instanceof Problem && (error.code === 'NOT_FOUND' || error.code === 'FORBIDDEN')) return
    throw error
  }
  await processEvent(tx, actor, request, 'AGENT_REPLIED', undefined, instant)
}

async function installed(tx: Tx) {
  return (
    await sql<{ enabled: boolean }>`select to_regclass('public.sla_cycles') is not null as enabled`.execute(
      tx,
    )
  ).rows[0]!.enabled
}

export async function serviceSharedComment(tx: Tx, actor: Context, issueId: string) {
  if (!(await installed(tx))) return
  const request = await tx
    .selectFrom('service_requests')
    .select('id')
    .where('issue_id', '=', issueId)
    .executeTakeFirst()
  if (request) await serviceAgentReplied(tx, actor, request.id)
}

export async function serviceStatusChanged(
  tx: Tx,
  actor: Context,
  issueId: string,
  from: string,
  to: string,
  instant?: Date,
) {
  if (from === to || !(await installed(tx))) return
  const request = await serviceRequests(tx)
    .where('r.issue_id', '=', issueId)
    .where('i.status_id', '=', to)
    .executeTakeFirst()
  if (!request) return
  const previous = await tx
    .selectFrom('statuses')
    .select('category')
    .where('id', '=', from)
    .executeTakeFirstOrThrow()
  await processEvent(tx, actor, request, 'STATUS', previous.category, instant)
}

export async function serviceWorkflowChanged(tx: Tx, actor: Context, workflowId: string) {
  if (!(await installed(tx))) return
  // Публикация схемы обновляет задачи одним SQL. Берём только те запросы,
  // где последняя запись истории действительно заменила статус.
  const { rows } = await sql<{ id: string; before_id: string; after_id: string }>`
    select i.id,h.before_data->>'status_id' as before_id,i.status_id as after_id
    from public.issues i
      join public.service_requests r on r.tenant_id=i.tenant_id and r.issue_id=i.id
      join public.issue_changes h on h.tenant_id=i.tenant_id and h.issue_id=i.id and h.issue_version=i.version
    where i.workflow_version_id=${workflowId}::uuid and i.purged_at is null
      and h.kind='issue.workflow_changed' and i.status_id::text<>h.before_data->>'status_id'
    order by i.id`.execute(tx)
  for (const row of rows) await serviceStatusChanged(tx, actor, row.id, row.before_id, row.after_id)
}

export async function serviceSla(
  tx: Tx,
  actor: Context,
  requestId: string,
  now = new Date(),
): Promise<SlaHistory> {
  const request = await agentRequest(tx, actor, requestId)
  const history = await readCycles(tx, [request.id], now, false)
  return { request_id: request.id, cycles: history.get(request.id) ?? [] }
}

// Конкурирующие процессы пропускают занятые циклы. Ни локальные таймеры, ни
// счётчики вызовов не нужны, просроченные записи останутся в БД до фиксации.
export async function tickServiceSla(db: Db, now = new Date()) {
  let total = 0
  for (const tenant_id of await listActiveTenantIds(db)) {
    total += await withTenant(db, tenant_id, async (tx) => {
      if (!(await installed(tx)) || !(await hasFeature(tx, { tenant_id }, 'SERVICE'))) return 0
      const due = await cycles(tx)
        .where('c.next_check_at', '<=', now)
        .orderBy('c.next_check_at')
        .orderBy('c.id')
        .limit(100)
        .forUpdate('c')
        .skipLocked()
        .execute()
      let count = 0
      for (const row of due) {
        const actor = { tenant_id, user_id: null, trace_id: randomUUID() }
        if (await updateCycle(tx, actor, row, 'RUNNING', now)) count++
      }
      return count
    })
  }
  return total
}
