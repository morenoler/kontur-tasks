import type {} from '../../db/src/field-schema.js'
import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type {
  DisplayField,
  FieldConfiguration,
  FieldOperation,
  FieldQuery,
  FieldValue,
} from '../../contracts/src/fields.js'
import type { ApiFieldError } from '../../contracts/src/client.js'
import type { Context } from './context.js'
import { invalid, Problem } from './errors.js'
import { requireIssue, requireProject } from './permissions.js'
import { normalizedValue } from './field-values.js'

export type FieldScope = { project_id: string; type_id: string; issue_id?: string }
export type FieldRule = DisplayField & { readable: boolean }
const action = {
  CREATE: 'issue.create',
  VIEW: 'project.view',
  EDIT: 'issue.edit',
  TRANSITION: 'issue.transition',
}

/** Select the winning context before checking the screen. A more specific
 * context without this screen must not fall through to a broader one. */
export async function fieldRules(
  tx: Tx,
  ctx: Context,
  scope: FieldScope,
  operation: FieldOperation,
  useDefaults = operation === 'CREATE',
  audience: 'actor' | 'form' = 'actor',
): Promise<FieldRule[]> {
  const { project_id, type_id, issue_id } = scope
  const result = await sql<FieldRule>`
    SELECT f.id,f.name,f.kind,s.position,s.required,
      (pm.roles && f.read_roles) AS readable,
      (pm.roles && f.write_roles AND ${operation}::text <> 'VIEW') AS writable,
      CASE WHEN ${useDefaults}::boolean THEN c.default_value ELSE v.value END AS value,
      COALESCE((
        SELECT jsonb_agg(jsonb_build_object('id',o.id,'name',o.name,'active',o.active) ORDER BY o.position,o.id)
        FROM public.field_options o WHERE o.tenant_id=f.tenant_id AND o.field_id=f.id
          AND (o.active OR o.id=ANY(v.option_ids))
      ),'[]'::jsonb) AS options
    FROM public.custom_fields f
    ${
      audience === 'form'
        ? sql`CROSS JOIN (SELECT ARRAY['member']::text[] AS roles) pm`
        : sql`JOIN public.project_access pm ON pm.tenant_id=f.tenant_id AND pm.project_id=${project_id}::uuid
      AND pm.user_id=${ctx.user_id}::uuid`
    }
    JOIN LATERAL (
      SELECT c.id,c.default_value FROM public.field_contexts c
      WHERE c.tenant_id=f.tenant_id AND c.field_id=f.id
        AND (c.project_id IS NULL OR c.project_id=${project_id}::uuid)
        AND (c.type_id IS NULL OR c.type_id=${type_id}::uuid)
      ORDER BY num_nonnulls(c.project_id,c.type_id) DESC,c.id
      LIMIT 1
    ) c ON true
    JOIN public.screen_fields s ON s.tenant_id=f.tenant_id AND s.context_id=c.id AND s.operation=${operation}
    LEFT JOIN public.issue_field_values v ON v.tenant_id=f.tenant_id AND v.field_id=f.id AND v.issue_id=${issue_id ?? null}::uuid
    WHERE f.tenant_id=${ctx.tenant_id}::uuid AND f.active AND (f.project_id IS NULL OR f.project_id=${project_id}::uuid)
    ORDER BY s.position,f.id
  `.execute(tx)
  return result.rows
}

export async function screenFields(
  tx: Tx,
  ctx: Context,
  scope: FieldScope,
  operation: FieldOperation,
): Promise<DisplayField[]> {
  return (await fieldRules(tx, ctx, scope, operation)).flatMap(({ readable, ...field }) =>
    readable ? [field] : [],
  )
}

export async function configuration(
  tx: Tx,
  ctx: Context,
  project_id: string,
  query: FieldQuery,
): Promise<FieldConfiguration> {
  const { type_id, operation, issue_id } = query
  await requireProject(tx, ctx, project_id, action[operation])
  if (issue_id) {
    const issue = await requireIssue(tx, ctx, issue_id, action[operation])
    if (issue.project_id !== project_id || issue.type_id !== type_id || operation === 'CREATE')
      throw new Problem('NOT_FOUND')
  }
  const rows = await tx
    .selectFrom('scheme_bindings as b')
    .innerJoin('issue_types as t', 'b.type_id', 't.id')
    .innerJoin('workflow_versions as w', 'w.id', 'b.workflow_version_id')
    .select([
      't.id',
      't.name',
      't.name_en',
      't.code',
      't.level',
      'w.initial_status_id',
      'b.workflow_version_id',
    ])
    .where('b.project_id', '=', project_id)
    .where('b.active', '=', true)
    .where('t.active', '=', true)
    .where('w.state', '=', 'PUBLISHED')
    .orderBy('t.position')
    .orderBy('t.id')
    .execute()
  const current = rows.find((t) => t.id === type_id)
  if (!current) invalid('type_id', 'UNAVAILABLE')
  return {
    type_id,
    operation,
    types: rows.map(({ id, name, name_en, code, level }) => ({ id, name, name_en, code, level })),
    workflow_version_id: current.workflow_version_id,
    initial_status_id: current.initial_status_id,
    fields: await screenFields(tx, ctx, { project_id, type_id, issue_id }, operation),
  }
}

type FieldChanges = {
  before: Record<string, FieldValue>
  after: Record<string, FieldValue>
  values: Pick<DisplayField, 'id' | 'kind' | 'value'>[]
}
export function historyKey(id: string) {
  return 'cf[' + id + ']'
}

export async function validateCustom(
  tx: Tx,
  ctx: Context,
  scope: FieldScope,
  operation: Exclude<FieldOperation, 'VIEW'>,
  input: Record<string, FieldValue> = {},
  errors: ApiFieldError[] = [],
  configuredRules?: FieldRule[],
  defaults?: Record<string, FieldValue>,
): Promise<FieldChanges> {
  const rules = configuredRules ?? (await fieldRules(tx, ctx, scope, operation))
  const diff: FieldChanges = { before: {}, after: {}, values: [] }
  for (const id of Object.keys(input)) {
    const rule = rules.find((r) => r.id === id && r.readable)
    if (!rule) errors.push({ field: 'custom_fields.' + id, code: 'UNAVAILABLE' })
    else if (!rule.writable) throw new Problem('FORBIDDEN')
  }
  const candidates = new Map<string, string[]>()
  for (const rule of rules) {
    const { id, kind, readable, writable, value, options, required } = rule
    const field = readable ? 'custom_fields.' + id : 'custom_fields'
    const before = operation === 'CREATE' ? null : value
    const supplied = Object.hasOwn(input, id)
    const next = supplied
      ? normalizedValue(kind, input[id]!, options, before)
      : (value ?? defaults?.[id] ?? null)
    if (next === undefined) errors.push({ field, code: 'INVALID' })
    else if (required && next === null) {
      if (!readable || !writable) throw new Problem('FORBIDDEN')
      errors.push({ field, code: 'REQUIRED' })
    } else if (JSON.stringify(next) !== JSON.stringify(before)) {
      if (kind === 'USER' && typeof next === 'string')
        candidates.set(next, [...(candidates.get(next) ?? []), field])
      diff.before[historyKey(id)] = before
      diff.after[historyKey(id)] = next
      diff.values.push({ id, kind, value: next })
    }
  }
  if (candidates.size) {
    const available = await tx
      .selectFrom('project_access')
      .select('user_id')
      .where('project_id', '=', scope.project_id)
      .where('user_id', 'in', [...candidates.keys()])
      .execute()
    for (const { user_id } of available) candidates.delete(user_id)
    for (const fields of candidates.values())
      for (const field of fields) errors.push({ field, code: 'UNAVAILABLE' })
  }
  if (errors.length) throw new Problem('VALIDATION_ERROR', errors)
  return diff
}

export async function saveCustom(tx: Tx, ctx: Context, issue_id: string, values: FieldChanges['values']) {
  const clear = values.filter((v) => v.value === null).map((v) => v.id)
  if (clear.length)
    await tx
      .deleteFrom('issue_field_values')
      .where('issue_id', '=', issue_id)
      .where('field_id', 'in', clear)
      .execute()
  const rows = values
    .filter((v) => v.value !== null)
    .map(({ id, kind, value }) => ({
      tenant_id: ctx.tenant_id,
      issue_id,
      field_id: id,
      kind,
      value: JSON.stringify(value),
    }))
  if (rows.length)
    await tx
      .insertInto('issue_field_values')
      .values(rows)
      .onConflict((c) =>
        c.columns(['tenant_id', 'issue_id', 'field_id']).doUpdateSet({
          kind: sql`excluded.kind`,
          value: sql`excluded.value`,
          version: sql`issue_field_values.version+1`,
          updated_at: sql`clock_timestamp()`,
        }),
      )
      .execute()
}
