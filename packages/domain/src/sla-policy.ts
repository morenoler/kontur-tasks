import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { SlaRuleRow } from '../../db/src/service-sla-schema.js'
import type {
  SlaCalendar,
  SlaEvent,
  SlaInput,
  SlaMetric,
  SlaPolicy,
  SlaSettings,
} from '../../contracts/src/service-queues.js'
import { slaMetrics } from '../../contracts/src/service-queue-options.js'
import type { Context } from './context.js'
import { audit } from './audit.js'
import { checkVersion, invalid } from './errors.js'
import { emitEvent } from './events.js'
import { SlaCalendarClock } from './sla-calendar.js'
import { requireServiceAdmin } from './service-access.js'

export type SlaCatalog = { statuses: Set<string>; priorities: Set<string>; types: Set<string> }
export type SlaFacts = { priority_id: string; request_type_id: string; channel: string }
export type SlaRule = Pick<SlaRuleRow, 'id' | 'definition' | 'version'> & { calendar: SlaCalendar }
export type ServiceEvent = {
  kind: 'CREATED' | 'AGENT_REPLIED' | 'STATUS'
  status_id: string
  category: string
  previous?: string
}

export function acceptsEvent(events: SlaEvent[], event: ServiceEvent) {
  return events.some((condition) => {
    if (typeof condition !== 'string')
      return event.kind === 'STATUS' && event.status_id === condition.status_id
    if (event.kind !== 'STATUS') return event.kind === condition
    if (condition === 'REOPENED') return event.previous === 'DONE' && event.category !== 'DONE'
    return condition === 'DONE' && event.previous !== 'DONE' && event.category === 'DONE'
  })
}

export function selectPolicy<T extends Pick<SlaRule, 'definition'>>(
  rules: T[],
  metric: SlaMetric,
  request: SlaFacts,
): T {
  return (
    rules.find(
      ({ definition: rule }) =>
        rule.metric === metric &&
        Object.entries(rule.when).every(([key, value]) => request[key as keyof SlaFacts] === value),
    ) ?? invalid('policies', 'FALLBACK_REQUIRED')
  )
}

const eventKey = (event: SlaEvent) => (typeof event === 'string' ? event : event.status_id)
export function validateSla(input: SlaInput, catalog: SlaCatalog) {
  const calendars = new Map<string, SlaCalendarClock>()
  for (const item of input.calendars) {
    if (calendars.has(item.code)) invalid('calendars', 'DUPLICATE_CALENDAR')
    calendars.set(item.code, new SlaCalendarClock(item))
  }
  for (const metric of slaMetrics) {
    const rules = input.policies
      .filter((rule) => rule.metric === metric)
      .sort((a, b) => a.priority - b.priority)
    if (!rules.length) invalid('policies', 'FALLBACK_REQUIRED')
    for (const [index, rule] of rules.entries()) {
      if (rules[index - 1]?.priority === rule.priority) invalid('priority', 'DUPLICATE_PRIORITY')
      if ((index === rules.length - 1) !== (Object.keys(rule.when).length === 0))
        invalid('policies', 'FALLBACK_REQUIRED')
      const clock = calendars.get(rule.calendar)
      if (!clock) invalid('calendar', 'UNKNOWN_CALENDAR')
      clock.validateTarget(rule.target_seconds)
      const { priority_id, request_type_id } = rule.when
      if (priority_id && !catalog.priorities.has(priority_id)) invalid('priority_id', 'UNKNOWN_PRIORITY')
      if (request_type_id && !catalog.types.has(request_type_id))
        invalid('request_type_id', 'UNKNOWN_REQUEST_TYPE')
      const eventIds = [
        ...rule.start,
        ...rule.finish,
        ...rule.pause_status_ids.map((status_id) => ({ status_id })),
      ]
      if (new Set(eventIds.map(eventKey)).size !== eventIds.length) invalid('events', 'DUPLICATE_EVENT')
      if (eventIds.some((e) => typeof e !== 'string' && !catalog.statuses.has(e.status_id)))
        invalid('status_id', 'UNKNOWN_STATUS')
    }
  }
}

async function defaultSettings(tx: Tx, project_id: string): Promise<SlaSettings> {
  const waiting = await tx
    .selectFrom('project_statuses as ps')
    .innerJoin('statuses as s', 's.id', 'ps.status_id')
    .select('s.id')
    .where('ps.project_id', '=', project_id)
    .where('s.code', '=', 'WAITING_CUSTOMER')
    .executeTakeFirst()
  return {
    project_id,
    version: 1,
    calendars: [
      {
        code: 'ALWAYS',
        name: 'Круглосуточно',
        time_zone: 'UTC',
        week: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, start: '00:00', end: '24:00' })),
        exceptions: [],
      },
    ],
    policies: [
      {
        metric: 'FIRST_RESPONSE',
        priority: 1,
        calendar: 'ALWAYS',
        target_seconds: 14400,
        when: {},
        start: ['CREATED'],
        pause_status_ids: [],
        finish: ['AGENT_REPLIED'],
      },
      {
        metric: 'RESOLUTION',
        priority: 1,
        calendar: 'ALWAYS',
        target_seconds: 86400,
        when: {},
        start: ['CREATED', 'REOPENED'],
        pause_status_ids: waiting ? [waiting.id] : [],
        finish: ['DONE'],
      },
    ],
  }
}

async function lockSettings(tx: Tx, projectId: string) {
  await sql`select pg_advisory_xact_lock(hashtextextended('service-sla:' || ${projectId}::text,0))`.execute(
    tx,
  )
}
async function revision(tx: Tx, projectId: string) {
  const last = await tx
    .selectFrom('sla_policies')
    .select('version')
    .where('project_id', '=', projectId)
    .orderBy('version', 'desc')
    .limit(1)
    .executeTakeFirst()
  return last?.version
}

async function writeSettings(tx: Tx, tenant_id: string, input: SlaInput, version: number) {
  const common = { tenant_id, project_id: input.project_id, version }
  const calendars = await tx
    .insertInto('service_calendars')
    .values(input.calendars.map((definition) => ({ ...common, code: definition.code, definition })))
    .returning(['id', 'code'])
    .execute()
  const byCode = new Map(calendars.map((item) => [item.code, item.id]))
  const rules = input.policies.map((definition) => ({
    ...common,
    definition,
    metric: definition.metric,
    priority: definition.priority,
    target_seconds: definition.target_seconds,
    calendar_id: byCode.get(definition.calendar)!,
  }))
  return tx.insertInto('sla_policies').values(rules).returning('id').executeTakeFirstOrThrow()
}

async function availableSettings(tx: Tx, project_id: string): Promise<SlaCatalog> {
  const statuses = await tx
    .selectFrom('project_statuses')
    .where('project_id', '=', project_id)
    .select('status_id')
    .execute()
  const priorities = await tx.selectFrom('priorities').select('id').execute()
  const types = await sql<{
    id: string
  }>`select id from public.request_types where project_id=${project_id}::uuid and enabled`.execute(tx)
  return {
    statuses: new Set(statuses.map((row) => row.status_id)),
    priorities: new Set(priorities.map((row) => row.id)),
    types: new Set(types.rows.map((row) => row.id)),
  }
}

async function readRules(tx: Tx, projectId: string, version: string): Promise<SlaRule[]> {
  return tx
    .selectFrom('sla_policies as p')
    .innerJoin('service_calendars as c', 'c.id', 'p.calendar_id')
    .where('p.project_id', '=', projectId)
    .where('p.version', '=', version)
    .select(['p.id', 'p.version', 'p.definition', 'c.definition as calendar'])
    .orderBy('p.metric')
    .orderBy('p.priority')
    .execute()
}

export async function activeSlaRules(tx: Tx, tenant_id: string, projectId: string) {
  let current = await revision(tx, projectId)
  if (!current) {
    await lockSettings(tx, projectId)
    current = await revision(tx, projectId)
    if (!current) {
      await writeSettings(tx, tenant_id, await defaultSettings(tx, projectId), 1)
      current = '1'
    }
  }
  return readRules(tx, projectId, current)
}

export async function getSlaSettings(tx: Tx, actor: Context, project_id: string): Promise<SlaSettings> {
  await requireServiceAdmin(tx, actor, project_id)
  const current = await revision(tx, project_id)
  if (!current) return defaultSettings(tx, project_id)
  const calendars = await tx
    .selectFrom('service_calendars')
    .select('definition')
    .where('project_id', '=', project_id)
    .where('version', '=', current)
    .orderBy('code')
    .execute()
  const policies: SlaPolicy[] = (await readRules(tx, project_id, current)).map((rule) => rule.definition)
  return { project_id, version: Number(current), calendars: calendars.map((row) => row.definition), policies }
}

export async function updateSlaSettings(tx: Tx, actor: Context, input: SlaInput, expected: number) {
  const { project_id } = input
  await requireServiceAdmin(tx, actor, project_id)
  await lockSettings(tx, project_id)
  checkVersion((await revision(tx, project_id)) ?? 1, expected)
  validateSla(input, await availableSettings(tx, project_id))
  const version = expected + 1
  const { id } = await writeSettings(tx, actor.tenant_id, input, version)
  await audit(tx, actor, {
    target_type: 'sla_policy',
    target_id: id,
    action: 'sla.published',
    changes: { project_id, version },
  })
  await emitEvent(tx, {
    tenant_id: actor.tenant_id,
    actor_id: actor.user_id,
    aggregate_type: 'sla_policy',
    aggregate_id: id,
    aggregate_version: version,
    event_type: 'sla.published',
    correlation_id: actor.trace_id,
    payload: { project_id },
  })
  return getSlaSettings(tx, actor, project_id)
}
