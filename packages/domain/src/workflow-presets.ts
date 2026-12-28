import type { Tx } from '../../db/src/index.js'
import type { Category } from '../../contracts/src/types.js'
import type { Condition, Assignment } from '../../contracts/src/workflow-rules.js'
import { Problem } from './errors.js'

export interface Preset {
  code: string
  name: string
  name_en: string
  initial: string
  statuses: readonly (readonly [string, string, string, Category])[]
  arcs: readonly (readonly [string, string, string, string, Condition?, Assignment?])[]
}
const resolve: Condition = { op: 'permission', action: 'issue.resolve' }
const close: Condition = { op: 'permission', action: 'issue.close' }
const assign: Assignment = { op: 'assign', to: 'current' }

// The engine enforces issue.transition and issue.resolve on entry to DONE.
// Closing an already resolved issue needs only the additional close grant.
export const classic: Preset = {
  code: 'CLASSIC',
  name: 'Классический',
  name_en: 'Classic',
  initial: 'OPEN',
  statuses: [
    ['OPEN', 'Открыта', 'Open', 'TODO'],
    ['IN_PROGRESS', 'В работе', 'In Progress', 'IN_PROGRESS'],
    ['RESOLVED', 'Решена', 'Resolved', 'DONE'],
    ['REOPENED', 'Открыта повторно', 'Reopened', 'TODO'],
    ['CLOSED', 'Закрыта', 'Closed', 'DONE'],
  ],
  arcs: [
    ['OPEN', 'IN_PROGRESS', 'Начать работу', 'Start', undefined, assign],
    ['OPEN', 'RESOLVED', 'Решить', 'Resolve'],
    ['OPEN', 'CLOSED', 'Закрыть', 'Close', close],
    ['IN_PROGRESS', 'OPEN', 'Остановить', 'Stop'],
    ['IN_PROGRESS', 'RESOLVED', 'Решить', 'Resolve'],
    ['IN_PROGRESS', 'CLOSED', 'Закрыть', 'Close', close],
    ['RESOLVED', 'REOPENED', 'Открыть снова', 'Reopen', resolve],
    ['RESOLVED', 'CLOSED', 'Закрыть', 'Close', close],
    ['REOPENED', 'IN_PROGRESS', 'Начать работу', 'Start', undefined, assign],
    ['REOPENED', 'RESOLVED', 'Решить', 'Resolve'],
    ['REOPENED', 'CLOSED', 'Закрыть', 'Close', close],
    ['CLOSED', 'REOPENED', 'Открыть снова', 'Reopen', resolve],
  ],
}

// Run under the tenant configuration lock. Projects bind to an immutable
// published revision. Later edits will publish a separate workflow revision.
export async function preset(tx: Tx, tenant_id: string, definition: Preset) {
  const installed = await tx
    .selectFrom('workflows as w')
    .innerJoin('workflow_versions as v', 'v.workflow_id', 'w.id')
    .where('w.tenant_id', '=', tenant_id)
    .where('w.code', '=', definition.code)
    .where('w.active', '=', true)
    .where('v.state', '=', 'PUBLISHED')
    .select('v.id')
    .executeTakeFirst()
  if (!installed) {
    await tx
      .insertInto('statuses')
      .values(
        definition.statuses.map(([code, name, name_en, category], position) => ({
          tenant_id,
          code,
          name,
          name_en,
          category,
          position,
        })),
      )
      .onConflict((c) => c.columns(['tenant_id', 'code']).doNothing())
      .execute()
  }
  const statuses = await tx
    .selectFrom('statuses')
    .select(['id', 'category', 'code'])
    .where('tenant_id', '=', tenant_id)
    .where('active', '=', true)
    .where(
      'code',
      'in',
      definition.statuses.map(([code]) => code),
    )
    .execute()
  const byCode = new Map(statuses.map((row) => [row.code, row]))
  if (definition.statuses.some(([code, , , category]) => byCode.get(code)?.category !== category))
    throw new Problem('CONFLICT')
  if (installed) return { statuses, workflow_version_id: installed.id }
  const workflow = await tx
    .insertInto('workflows')
    .values({ tenant_id, code: definition.code, name: definition.name, name_en: definition.name_en })
    .returning('id')
    .executeTakeFirstOrThrow()
  const version = await tx
    .insertInto('workflow_versions')
    .values({
      tenant_id,
      workflow_id: workflow.id,
      state: 'PUBLISHED',
      initial_status_id: byCode.get(definition.initial)!.id,
    })
    .returning('id')
    .executeTakeFirstOrThrow()
  await tx
    .insertInto('transitions')
    .values(
      definition.arcs.map(([from, to, name, name_en, condition, action], position) => {
        const source = byCode.get(from)!
        const target = byCode.get(to)!
        const needsResolution = source.category !== 'DONE' && target.category === 'DONE'
        return {
          tenant_id,
          workflow_version_id: version.id,
          code: from + '_' + to,
          name,
          name_en,
          position,
          from_status_id: source.id,
          to_status_id: target.id,
          form: needsResolution ? { resolution_id: { required: true } } : {},
          conditions: { version: 1, all: condition ? [condition] : [] },
          actions: { version: 1, items: action ? [action] : [] },
        }
      }),
    )
    .execute()
  return { statuses, workflow_version_id: version.id }
}
