import type { Tx } from '../../db/src/index.js'
import { sql } from 'kysely'
import { Problem } from './errors.js'
import { preset, type Preset } from './workflow-presets.js'

import { operationalTypes } from '../../contracts/src/ops-options.js'
export { operationalTypes }
const flows: Preset[] = [
  {
    code: 'INCIDENT',
    name: 'Инцидент',
    name_en: 'Incident',
    initial: 'INCIDENT_DETECTED',
    statuses: [
      ['INCIDENT_DETECTED', 'Обнаружен', 'Detected', 'TODO'],
      ['INCIDENT_ACKNOWLEDGED', 'Принят', 'Acknowledged', 'IN_PROGRESS'],
      ['INCIDENT_RECOVERED', 'Восстановлен', 'Recovered', 'IN_PROGRESS'],
      ['INCIDENT_CLOSED', 'Закрыт', 'Closed', 'DONE'],
    ],
    arcs: [
      ['INCIDENT_DETECTED', 'INCIDENT_ACKNOWLEDGED', 'Принять', 'Acknowledge'],
      ['INCIDENT_ACKNOWLEDGED', 'INCIDENT_RECOVERED', 'Восстановить', 'Recover'],
      ['INCIDENT_RECOVERED', 'INCIDENT_CLOSED', 'Закрыть', 'Close'],
    ],
  },
  {
    code: 'PROBLEM',
    name: 'Проблема',
    name_en: 'Problem',
    initial: 'PROBLEM_OPEN',
    statuses: [
      ['PROBLEM_OPEN', 'Исследование', 'Investigating', 'TODO'],
      ['PROBLEM_CLOSED', 'Устранена', 'Fixed', 'DONE'],
    ],
    arcs: [['PROBLEM_OPEN', 'PROBLEM_CLOSED', 'Устранить причину', 'Resolve']],
  },
  {
    code: 'CHANGE',
    name: 'Изменение',
    name_en: 'Change',
    initial: 'CHANGE_REVIEW',
    statuses: [
      ['CHANGE_REVIEW', 'На согласовании', 'Under review', 'TODO'],
      ['CHANGE_RESERVED', 'Окно зарезервировано', 'Reserved', 'IN_PROGRESS'],
      ['CHANGE_RUNNING', 'Выполняется', 'Running', 'IN_PROGRESS'],
      ['CHANGE_DONE', 'Выполнено', 'Finished', 'DONE'],
    ],
    arcs: [
      ['CHANGE_REVIEW', 'CHANGE_RESERVED', 'Зарезервировать', 'Reserve'],
      ['CHANGE_RESERVED', 'CHANGE_REVIEW', 'Пересогласовать', 'Review'],
      ['CHANGE_RESERVED', 'CHANGE_RUNNING', 'Начать изменение', 'Start'],
      ['CHANGE_RUNNING', 'CHANGE_DONE', 'Завершить изменение', 'Finish'],
    ],
  },
]
export async function managedOpsType(tx: Tx, type_id: string) {
  return !!(await tx
    .selectFrom('issue_types')
    .select('id')
    .where('id', '=', type_id)
    .where('code', 'in', operationalTypes)
    .executeTakeFirst())
}

// The project's editable process belongs to ordinary requests. Dedicated
// bindings point at immutable revisions, so republishing it leaves an
// outstanding on-call incident and an approved deployment window intact.
export async function installOpsScheme(tx: Tx, tenant_id: string, project_id: string) {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended('ops-scheme:' || ${tenant_id}::text,0))`.execute(tx)
  const prior = await tx
    .selectFrom('scheme_bindings as b')
    .innerJoin('issue_types as t', 't.id', 'b.type_id')
    .select('b.id')
    .where('b.project_id', '=', project_id)
    .where('b.active', '=', true)
    .where('t.code', '=', 'INCIDENT')
    .executeTakeFirst()
  if (prior) return
  const { id: scheme_id } = await tx
    .insertInto('schemes')
    .values({ tenant_id, name: 'Сервисы и изменения', management_mode: 'TEAM' })
    .returning('id')
    .executeTakeFirstOrThrow()
  const { id: scheme_version_id } = await tx
    .insertInto('scheme_versions')
    .values({ tenant_id, scheme_id, state: 'PUBLISHED' })
    .returning('id')
    .executeTakeFirstOrThrow()
  for (const [index, definition] of flows.entries()) {
    const { code, name, name_en } = definition
    await tx
      .insertInto('issue_types')
      .values({ tenant_id, code, name, name_en, position: 30 + index, level: 0, parent_levels: [] })
      .onConflict((c) => c.columns(['tenant_id', 'code']).doNothing())
      .execute()
    const t = await tx
      .selectFrom('issue_types')
      .select('id')
      .where('code', '=', code)
      .where('active', '=', true)
      .where('level', '=', 0)
      .executeTakeFirst()
    if (!t) throw new Problem('CONFLICT')
    const flow = await preset(tx, tenant_id, definition)
    await tx
      .insertInto('scheme_bindings')
      .values({
        tenant_id,
        project_id,
        scheme_version_id,
        type_id: t.id,
        workflow_version_id: flow.workflow_version_id,
      })
      .execute()
  }
  await sql`WITH columns AS (
 SELECT b.id AS board_id,
  (array_agg(c.id ORDER BY c.position))[1] AS first_col,
  (array_agg(c.id ORDER BY c.position))[CASE WHEN count(*)>2 THEN 2 ELSE 1 END] AS work_col,
  (array_agg(c.id ORDER BY c.position DESC))[1] AS last_col
 FROM public.boards b JOIN public.board_columns c ON c.tenant_id=b.tenant_id AND c.board_id=b.id
 WHERE b.project_id=${project_id}::uuid AND b.tenant_id=${tenant_id}::uuid AND b.follows_workflow
 GROUP BY b.id)
 INSERT INTO public.board_column_statuses(tenant_id,board_id,status_id,column_id)
 SELECT s.tenant_id,c.board_id,s.id,CASE s.category WHEN 'TODO' THEN c.first_col WHEN 'DONE' THEN c.last_col ELSE c.work_col END
 FROM public.statuses s CROSS JOIN columns c WHERE s.tenant_id=${tenant_id}::uuid AND s.code=ANY(${flows.flatMap((f) => f.statuses.map(([code]) => code))}::text[])
 ON CONFLICT DO NOTHING`.execute(tx)
}
