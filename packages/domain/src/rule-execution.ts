import { randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { RuleRunRow, RuleRevision, StepRow } from '../../db/src/rules-schema.js'
import type { RuleNode, RuleStep } from '../../contracts/src/rules.js'
import { audit } from './audit.js'
import { emitEvent } from './events.js'
import { RuleLimit, codeFor, executeStep, type Outcome } from './rule-actions.js'
import { executionContext, initializeRun, loadTarget } from './rule-queue.js'
import { projectIds } from './rules.js'

const nil = '00000000-0000-0000-0000-000000000000'
const increment = sql<string>`version+1`
const tick = sql<Date>`clock_timestamp()`

async function save(tx: Tx, row: RuleRunRow, now: Date) {
  const terminal = !['QUEUED', 'RUNNING'].includes(row.state)
  const updated = await tx
    .updateTable('rule_runs')
    .set({
      version: increment,
      updated_at: tick,
      state: row.state,
      actions: row.actions,
      elapsed_ms: row.elapsed_ms,
      sequence: row.sequence,
      stack: sql`${JSON.stringify(row.stack)}::jsonb`,
      target_position: row.target_position,
      initialized: row.initialized,
      finished_at: terminal ? now : null,
      error_code: row.error_code,
      next_at: row.next_at,
    })
    .where('id', '=', row.id)
    .returning('version')
    .executeTakeFirstOrThrow()
  if (!terminal) return
  const ctx = { tenant_id: row.tenant_id, user_id: row.actor_id, trace_id: row.id }
  const changes = {
    rule_id: row.rule_id,
    state: row.state,
    revision: row.revision,
    actions: row.actions,
    error_code: row.error_code,
  }
  await audit(tx, ctx, {
    target_type: 'rule_run',
    target_id: row.id,
    action: 'rule.run.finished',
    outcome: row.state === 'SUCCEEDED' ? 'SUCCESS' : 'ERROR',
    changes,
  })
  await emitEvent(tx, {
    tenant_id: row.tenant_id,
    actor_id: row.actor_id,
    aggregate_type: 'rule_run',
    aggregate_id: row.id,
    aggregate_version: updated.version,
    event_type: 'rule.run.finished',
    correlation_id: row.id,
    causation_id: row.event_id,
    payload: changes,
  })
}

async function mark(tx: Tx, row: RuleRunRow, step: RuleStep, id: string, delivery_id: string | null) {
  const sequence = row.sequence + 1
  const marker = { state: step.state, detail: step.detail, delivery_id }
  await tx
    .insertInto('rule_steps')
    .values({
      id,
      tenant_id: row.tenant_id,
      run_id: row.id,
      sequence,
      ...step,
      branch_target_id: step.issue_id ?? nil,
      iteration: sequence,
      delivery_id,
    })
    .onConflict((c) =>
      c
        .columns(['tenant_id', 'run_id', 'sequence'])
        .doUpdateSet({
          ...marker,
          version: sql<string>`rule_steps.version+1`,
          updated_at: tick,
        })
        .where('rule_steps.state', 'in', ['WAITING', 'FAILED', 'UNKNOWN']),
    )
    .execute()
}
export function checkBudget(row: Pick<RuleRunRow, 'elapsed_ms' | 'actions'>, node: RuleNode) {
  if (row.elapsed_ms >= 600000 || (row.actions >= 1000 && !['condition', 'branch'].includes(node.kind)))
    throw new RuleLimit()
}

// One transaction per step. The run row is the exclusive cursor. A crash
// rolls back both the local effect and its marker. Nothing can move the
// cursor until the previous outcome is durably acknowledged.
async function advance(tx: Tx, row: RuleRunRow, definition: RuleRevision, now: Date) {
  const started = performance.now()
  let prior: StepRow | undefined
  let id: string = randomUUID()
  let result: Outcome
  let node: RuleNode | undefined
  const position = row.sequence + 1
  const graph = new Map(definition.nodes.map((n) => [n.id, n]))
  const frameBefore = row.stack[0]
  if (frameBefore) node = graph.get(frameBefore.node)
  if (row.state === 'QUEUED' || node?.kind === 'http')
    prior = await tx
      .selectFrom('rule_steps')
      .selectAll()
      .where('run_id', '=', row.id)
      .where('sequence', '=', position)
      .executeTakeFirst()
  if (prior) id = prior.id
  const wasQueued = row.state === 'QUEUED'
  row.next_at = now
  row.state = 'RUNNING'
  row.error_code = null
  await sql`SAVEPOINT rule_step`.execute(tx)
  const selecting = !row.initialized && ['release.published', 'schedule'].includes(definition.trigger.event)
  try {
    const actor = await executionContext(tx, row, definition)
    await initializeRun(tx, actor, row, definition)
    await loadTarget(tx, row, definition)
    if (selecting) {
      // Preserve the frozen result and first target even if the first
      // command fails. Retrying must never select a different population.
      await sql`RELEASE SAVEPOINT rule_step`.execute(tx)
      await sql`SAVEPOINT rule_step`.execute(tx)
    }
    const frame = row.stack[0]
    if (!frame) {
      row.state = 'SUCCEEDED'
      await sql`RELEASE SAVEPOINT rule_step`.execute(tx)
      return
    }
    node = graph.get(frame.node)!
    checkBudget(row, node)
    const projects = await projectIds(tx, row.rule_id, row.revision)
    await sql`SELECT set_config('app.rule_run_id',${row.id},true)`.execute(tx)
    result = await executeStep(
      {
        tx,
        actor,
        definition,
        projects,
        now: row.scheduled_at ?? now,
        project_id: row.project_id,
        event_id: row.event_id,
      },
      frame,
      node,
      { id, delivery_id: prior?.delivery_id ?? null, retry: wasQueued && !!prior },
    )
    if (row.elapsed_ms + performance.now() - started >= 600000) throw new RuleLimit()
    await sql`RELEASE SAVEPOINT rule_step`.execute(tx)
  } catch (error) {
    const reason = codeFor(error)
    await sql`ROLLBACK TO SAVEPOINT rule_step`.execute(tx)
    result = { state: 'FAILED', detail: reason, command: false, outgoing: [] }
  }
  // Wall time outside this transaction, including external backoff, is free.
  row.elapsed_ms += Math.ceil(performance.now() - started)
  const frame = row.stack[0]
  const { state, detail } = result
  if (frame && node) {
    await mark(
      tx,
      row,
      { node_id: node.id, kind: node.kind, state, detail, issue_id: frame.issue_id },
      id,
      result.delivery_id ?? prior?.delivery_id ?? null,
    )
  }
  if (state === 'FAILED' || state === 'UNKNOWN') {
    row.error_code = detail
    row.state = detail === 'LIMIT_EXCEEDED' ? 'LIMIT_EXCEEDED' : state
  } else if (state === 'WAITING') {
    row.next_at = new Date(now.valueOf() + 1000)
  } else {
    row.sequence = position
    if (result.command) row.actions++
    row.stack.splice(0, 1, ...result.outgoing)
    if (!row.stack.length) {
      await loadTarget(tx, row, definition)
      if (!row.stack.length) row.state = 'SUCCEEDED'
    }
  }
}

export async function executeOne(tx: Tx, now: Date) {
  const record = await tx
    .selectFrom('rule_runs as r')
    .innerJoin('rule_versions as v', (j) =>
      j.onRef('v.rule_id', '=', 'r.rule_id').onRef('v.revision', '=', 'r.revision'),
    )
    .selectAll('r')
    .select('v.definition')
    .where('r.state', 'in', ['QUEUED', 'RUNNING'])
    .where(sql<boolean>`public.module_enabled(r.tenant_id,'AUTOMATION')`)
    .where('r.next_at', '<=', now)
    .orderBy('r.next_at')
    .orderBy('r.id')
    .limit(1)
    .forUpdate('r')
    .skipLocked()
    .executeTakeFirst()
  if (!record) return false
  await advance(tx, record, record.definition, now)
  await save(tx, record, now)
  return true
}
