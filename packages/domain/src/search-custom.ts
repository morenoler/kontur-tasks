import { sql, type RawBuilder } from 'kysely'
import type { FieldKind } from '../../contracts/src/fields.js'
import type { Tx } from '../../db/src/index.js'
import type { Context } from './context.js'
import {
  customField,
  jqlError,
  operands,
  type Condition,
  type CustomField,
  type Sort,
  type Value,
} from './jql.js'
import { eventInstant, workDate } from './time.js'

type Option = { id: string; name: string }
type Definition = { id: string; kind: FieldKind; options: Option[] }
export type CustomPlan = { definitions: Map<string, Definition>; args: Map<Value, string> }
const fields: Record<FieldKind, RawBuilder<unknown>> = {
  TEXT: sql`v.text_value`,
  LONG_TEXT: sql`v.text_value`,
  URL: sql`v.text_value`,
  NUMBER: sql`v.number_value`,
  DATE: sql`v.date_value`,
  DATETIME: sql`v.instant_value`,
  CHECKBOX: sql`v.bool_value`,
  USER: sql`v.user_id`,
  SINGLE_SELECT: sql`v.option_ids`,
  MULTI_SELECT: sql`v.option_ids`,
}
const isText = (k: FieldKind) => k === 'TEXT' || k === 'LONG_TEXT' || k === 'URL'
const isSelect = (k: FieldKind) => k === 'SINGLE_SELECT' || k === 'MULTI_SELECT'
function parameter(d: Definition, v: Value) {
  const bad = (): never => jqlError(v.position, d.kind, 'Значение не подходит типу поля.', 'JQL_VALUE')
  if (v.kind === 'startOfDay') return d.kind === 'DATE' || d.kind === 'DATETIME' ? v.text : bad()
  if (v.kind === 'currentUser') return d.kind === 'USER' ? v.text : bad()
  if (d.kind === 'NUMBER') return v.kind === 'number' ? v.text : bad()
  if (d.kind === 'USER') return v.kind === 'uuid' ? v.text : bad()
  if (d.kind === 'CHECKBOX') return /^(true|false)$/i.test(v.text) ? v.text.toLowerCase() : bad()
  if (isSelect(d.kind)) {
    const matches = d.options.filter((o) =>
      v.kind === 'uuid' ? o.id === v.text : o.name.toLowerCase() === v.text.toLowerCase(),
    )
    return matches.length === 1 ? matches[0]!.id : bad()
  }
  try {
    if (d.kind === 'DATE') return workDate(v.text)
    if (d.kind === 'DATETIME') return eventInstant(v.text)
  } catch {
    return bad()
  }
  return v.text
}
// The most specific context wins, even if that context omits the field from
// the view screen. A broader fallback may not reveal a hidden value.
function screen(project: RawBuilder<unknown>, type: RawBuilder<unknown>) {
  return sql`exists(select from public.screen_fields sc where sc.tenant_id=f.tenant_id and sc.operation='VIEW'
 and sc.context_id=(select c.id from public.field_contexts c where c.tenant_id=f.tenant_id and c.field_id=f.id
 and (c.project_id is null or c.project_id=${project}) and (c.type_id is null or c.type_id=${type})
 order by num_nonnulls(c.project_id,c.type_id) desc,c.id limit 1))`
}
export async function customPlan(
  tx: Tx,
  ctx: Context,
  clauses: Condition[],
  order: Sort[],
): Promise<CustomPlan> {
  const args = new Map<Value, string>()
  const definitions = new Map<string, Definition>()
  const names = [...new Set([...clauses, ...order].map((c) => c.field).filter(customField))]
  if (!names.length) return { definitions, args }
  const { rows } =
    await sql<Definition>`select f.id,f.kind,coalesce((select jsonb_agg(jsonb_build_object('id',o.id,'name',o.name)) from public.field_options o
 where o.tenant_id=f.tenant_id and o.field_id=f.id),'[]'::jsonb) as options
 from public.custom_fields f where f.tenant_id=${ctx.tenant_id}::uuid and f.id=any(${names.map((n) => n.slice(3, -1))}::uuid[]) and f.active
 and exists(select from public.project_access pm
 join public.projects pr on pr.tenant_id=pm.tenant_id and pr.id=pm.project_id and pr.archived_at is null
 join public.scheme_bindings sb on sb.tenant_id=pm.tenant_id and sb.project_id=pm.project_id and sb.active
 where pm.tenant_id=f.tenant_id and pm.user_id=${ctx.user_id}::uuid and pm.roles && f.read_roles
 and (f.project_id is null or f.project_id=pm.project_id)
 and ${screen(sql`pm.project_id`, sql`sb.type_id`)})`.execute(tx)
  for (const name of names) {
    const d = rows.find((r) => r.id === name.slice(3, -1))
    const relevant = clauses.filter((c) => c.field === name)
    if (!d) jqlError(relevant[0]?.position ?? 1, 'visible field', 'Поле недоступно для поиска.', 'JQL_VALUE')
    definitions.set(name, d)
    for (const c of relevant) {
      if (
        (c.operator === '~' && !isText(d.kind)) ||
        (/^[<>]/.test(c.operator) && !['NUMBER', 'DATE', 'DATETIME'].includes(d.kind))
      )
        jqlError(c.position, d.kind, 'Оператор не подходит типу поля.', 'JQL_VALUE')
      for (const v of operands(c)) args.set(v, parameter(d, v))
    }
  }
  return { definitions, args }
}
function visible(ctx: Context, id: string) {
  return sql`from public.custom_fields f join public.project_access pm on pm.tenant_id=f.tenant_id
 and pm.project_id=i.project_id and pm.user_id=${ctx.user_id}::uuid and pm.roles && f.read_roles
 left join public.issue_field_values v on v.tenant_id=f.tenant_id and v.field_id=f.id and v.issue_id=i.id
 where f.tenant_id=i.tenant_id and f.id=${id}::uuid and f.active and (f.project_id is null or f.project_id=i.project_id)
 and ${screen(sql`i.project_id`, sql`i.type_id`)}`
}
export function customSort(ctx: Context, plan: CustomPlan, field: CustomField) {
  const d = plan.definitions.get(field)!
  return sql`(select ${fields[d.kind]} ${visible(ctx, d.id)})`
}
export function customTest(c: Condition, ctx: Context, plan: CustomPlan, today: string, midnight: string) {
  const d = plan.definitions.get(c.field)!
  const col = fields[d.kind]
  const values = operands(c).map((v) =>
    v.kind === 'currentUser'
      ? ctx.user_id
      : v.kind === 'startOfDay'
        ? d.kind === 'DATE'
          ? today
          : midnight
        : plan.args.get(v)!,
  )
  const neg = c.operator === '!=' || c.operator === 'NOT IN'
  function test() {
    if (c.operator === 'IS EMPTY') return sql`${col} is null`
    if (c.operator === 'IS NOT EMPTY') return sql`${col} is not null`
    if (isSelect(d.kind)) {
      const overlap = sql`${col} && ${values}::uuid[]`
      return neg ? sql`not (${overlap})` : overlap
    }
    if (c.operator === '~')
      return sql`strpos(lower(${col} collate pg_catalog."pg_c_utf8"),lower(${values[0]}::text collate pg_catalog."pg_c_utf8"))>0`
    if (c.operator === 'IN' || c.operator === 'NOT IN')
      return sql`${col} ${neg ? sql`not` : sql``} in (${sql.join(values)})`
    const op = { '=': sql`=`, '!=': sql`<>`, '>': sql`>`, '>=': sql`>=`, '<': sql`<`, '<=': sql`<=` }
    return sql`${col} ${op[c.operator as keyof typeof op]} ${values[0]}`
  }
  // An unreadable field cannot even satisfy IS EMPTY.
  return sql`exists(select 1 ${visible(ctx, d.id)} and (${test()}))`
}
