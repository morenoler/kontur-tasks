import { sql, type RawBuilder } from 'kysely'
import { z } from 'zod'
import type {
  Category,
  DictionaryEntry,
  IssueRef,
  IssueType,
  Person,
  Status,
} from '../../contracts/src/types.js'
import type { Page } from '../../contracts/src/client.js'
import type { Tx } from '../../db/src/index.js'
import type { Context } from './context.js'
import { invalid, Problem } from './errors.js'
import { decodeCursor, encodeCursor, pageResult, pageSize } from './pagination.js'
import { catalogVisible, issueVisible } from './permissions.js'
import { customPlan, customSort, customTest, type CustomPlan } from './search-custom.js'
import { historical } from './search-history.js'
import { inCollection, manyValues, neighbors, resolveSets } from './search-multiple.js'
import { dateAt, dateRange } from './time.js'
import {
  jqlError,
  parseJql,
  searchFields,
  customField,
  multipleField,
  operands,
  type Value,
  type ScalarField,
  type Comparison,
  type Condition,
  type Expression,
  type Field,
  type SearchField,
  type Sort,
} from './jql.js'

export interface SearchInput {
  jql: string
  fields: readonly string[]
  limit?: number
  cursor?: string
}

export type SearchRow = { id: string; key: string; version: number } & Partial<{
  project: string
  points: number | null
  labels: string[]
  component: string[]
  sprint: string[]
  fixVersion: string[]
  issue: string
  summary: string
  type: IssueType
  status: Status
  statusCategory: Category
  assignee: Person | null
  reporter: Person
  priority: DictionaryEntry
  resolution: DictionaryEntry | null
  parent: IssueRef | null
  due: string | null
  created: string
  updated: string
}>

type Fragment = RawBuilder<unknown>
const catalogTables = {
  type: 'issue_types',
  status: 'statuses',
  priority: 'priorities',
  resolution: 'resolutions',
} as const
type CatalogField = keyof typeof catalogTables
type Entry = {
  field: CatalogField
  id: string
  code: string
  name: string
  name_en: string
  position: number
}
const catalogField = (field: Field): field is CatalogField => Object.hasOwn(catalogTables, field)

const columns: Record<ScalarField, Fragment> = {
  project: sql`p.key`,
  points: sql`i.points`,
  issue: sql`i.key`,
  summary: sql`i.summary`,
  type: sql`i.type_id`,
  status: sql`i.status_id`,
  statusCategory: sql`s.category`,
  assignee: sql`i.assignee_id`,
  reporter: sql`i.reporter_id`,
  priority: sql`i.priority_id`,
  resolution: sql`i.resolution_id`,
  parent: sql`parent.key`,
  due: sql`i.due_date`,
  created: sql`i.created_at`,
  updated: sql`i.updated_at`,
}
const sortColumns: Record<ScalarField, Fragment> = {
  ...columns,
  type: sql`ty.position`,
  status: sql`s.position`,
  priority: sql`pr.position`,
  resolution: sql`r.position`,
  assignee: sql`assignee.name`,
  reporter: sql`reporter.name`,
}

function dictionary(alias: 'ty' | 's' | 'pr' | 'r') {
  const d = sql.id(alias)
  return sql`jsonb_build_object('id', ${d}.id, 'name', ${d}.name, 'name_en', ${d}.name_en, 'code', ${d}.code)`
}

const projection: Record<ScalarField, Fragment> = {
  ...columns,
  type: sql`(${dictionary('ty')} || jsonb_build_object('level', ty.level))`,
  status: sql`(${dictionary('s')} || jsonb_build_object('category', s.category))`,
  assignee: sql`CASE WHEN assignee.id IS NOT NULL THEN jsonb_build_object('id',assignee.id,'name',assignee.name) END`,
  reporter: sql`jsonb_build_object('id',reporter.id,'name',reporter.name)`,
  priority: dictionary('pr'),
  resolution: sql`CASE WHEN r.id IS NOT NULL THEN ${dictionary('r')} END`,
  parent: sql`CASE WHEN parent.id IS NOT NULL THEN jsonb_build_object('id',parent.id,'key',parent.key,'summary',parent.summary) END`,
  created: sql`to_char(i.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
  updated: sql`to_char(i.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
}

function project(ctx: Context, fields: SearchField[]) {
  const pairs = fields.flatMap((field) =>
    field === 'key' || field === 'id'
      ? []
      : [sql`${field}::text`, multipleField(field) ? manyValues(ctx, field, true) : projection[field]],
  )
  return pairs.length ? sql`jsonb_build_object(${sql.join(pairs)})` : sql`'{}'::jsonb`
}

function joins(ctx: Context, needed: Set<SearchField>) {
  const parts: Fragment[] = []
  if (needed.has('project')) parts.push(sql`JOIN projects p ON p.tenant_id=i.tenant_id AND p.id=i.project_id`)
  if (needed.has('type')) parts.push(sql`JOIN issue_types ty ON ty.tenant_id=i.tenant_id AND ty.id=i.type_id`)
  if (needed.has('status') || needed.has('statusCategory'))
    parts.push(sql`JOIN statuses s ON s.tenant_id=i.tenant_id AND s.id=i.status_id`)
  if (needed.has('priority'))
    parts.push(sql`JOIN priorities pr ON pr.tenant_id=i.tenant_id AND pr.id=i.priority_id`)
  if (needed.has('resolution'))
    parts.push(sql`LEFT JOIN resolutions r ON r.tenant_id=i.tenant_id AND r.id=i.resolution_id`)
  if (needed.has('reporter')) parts.push(sql`JOIN users reporter ON reporter.id=i.reporter_id`)
  if (needed.has('assignee')) parts.push(sql`LEFT JOIN users assignee ON assignee.id=i.assignee_id`)
  if (needed.has('parent'))
    parts.push(sql`LEFT JOIN issues parent ON parent.id=i.parent_id AND parent.tenant_id=i.tenant_id
    AND parent.project_id=i.project_id AND ${issueVisible(ctx, 'parent')}`)
  return parts.length ? sql.join(parts, sql` `) : sql``
}

export function checkedFields(input: readonly string[], label = 'fields'): SearchField[] {
  const result = z.array(z.enum(searchFields)).max(searchFields.length).safeParse(input)
  if (!result.success || new Set(result.data).size !== result.data.length) invalid(label)
  return result.data
}

function conditions(expr: Expression): Condition[] {
  return expr.kind === 'condition' ? [expr] : expr.children.flatMap(conditions)
}

function byVisibleName(rows: Entry[], condition: Condition, value: Value): Entry {
  const visible = rows.filter((entry) => entry.field === condition.field)
  const key = value.text.toLowerCase()
  if (value.kind === 'uuid') {
    const exact = visible.find((entry) => entry.id === key)
    if (exact) return exact
  } else {
    // A code wins even if a different entry displays that code as its translated name.
    const exact = visible.find((entry) => entry.code.toLowerCase() === key)
    if (exact) return exact
    const names = visible.filter(
      (entry) => entry.name.toLowerCase() === key || entry.name_en.toLowerCase() === key,
    )
    if (names.length === 1) return names[0]!
    if (names.length > 1)
      jqlError(value.position, 'code or UUID', 'Имя неоднозначно. Укажите код или UUID.', 'JQL_VALUE')
    // The W4 example calls the standard NORMAL priority «Средний». Explicit names take precedence.
    if (condition.field === 'priority' && (key === 'средний' || key === 'обычный')) {
      const standard = visible.find((entry) => entry.code === 'NORMAL')
      if (standard) return standard
    }
  }
  jqlError(
    value.position,
    'visible name, code or UUID',
    'Значение не найдено среди доступных вариантов.',
    'JQL_VALUE',
  )
}

/** Resolve all dictionary predicates in one round trip. No row or label is cached across principals. */
export async function prepareSearch(tx: Tx, ctx: Context, text: string) {
  const query = parseJql(text)
  const clauses = conditions(query.where)
  const work = clauses.filter((clause) => operands(clause).length && catalogField(clause.field))
  const resolved = new Map<Value, Entry>()
  if (work.length) {
    const sources = [...new Set(work.map((item) => item.field).filter(catalogField))]
    const selects = sources.map(
      (field) => sql`
      SELECT ${field}::text AS field, c.id, c.code, c.name, c.name_en, c.position
      FROM ${sql.id(catalogTables[field])} c WHERE ${catalogVisible(ctx, field, 'c')}
    `,
    )
    const { rows } = await sql<Entry>`${sql.join(selects, sql` UNION ALL `)}`.execute(tx)
    for (const clause of work)
      for (const value of operands(clause)) resolved.set(value, byVisibleName(rows, clause, value))
  }
  const custom = await customPlan(tx, ctx, clauses, query.order)
  const sets = await resolveSets(tx, ctx, query.where, clauses)
  return { ...query, clauses, resolved, custom, sets }
}

type Evaluation = {
  actor: Context
  instant: string
  today: string
  midnight: string
  resolved: Map<Value, Entry>
  custom: CustomPlan
  sets: Map<Value, string>
}

const comparisons: Record<Exclude<Comparison, '~'>, Fragment> = {
  '=': sql`=`,
  '!=': sql`<>`,
  '<': sql`<`,
  '>': sql`>`,
  '<=': sql`<=`,
  '>=': sql`>=`,
}

function compile(node: Expression, context: Evaluation): Fragment {
  if (node.kind !== 'condition') {
    const children = node.children.map((child) => compile(child, context))
    return sql`(${sql.join(children, node.kind === 'or' ? sql` OR ` : sql` AND `)})`
  }
  const { field, operator, value } = node
  if (customField(field))
    return customTest(node, context.actor, context.custom, context.today, context.midnight)
  if (multipleField(field)) return inCollection(context.actor, node, field, context.sets)
  if (node.set?.kind === 'linkedIssues') return neighbors(context.actor, node.set.key, operator === 'NOT IN')
  let column = columns[field]
  function parameterOf(v: Value) {
    if (v.kind === 'currentUser') return context.actor.user_id
    if (v.kind === 'startOfDay') return field === 'due' ? context.today : context.midnight
    return context.resolved.get(v)?.id ?? v.text
  }
  if (operator === 'CHANGED' || operator === 'WAS')
    return historical(node, context.instant, context.midnight, value ? parameterOf(value) : undefined)
  if (operator === 'IN' || operator === 'NOT IN') {
    const values = operands(node)
    const negative = operator === 'NOT IN'
    if (field === 'parent') {
      const tests = values.map((v) =>
        v.kind === 'uuid' ? sql`parent.id=${v.text}::uuid` : sql`parent.key=${v.text}`,
      )
      return sql`${negative ? sql`not` : sql``} (${sql.join(tests, sql` or `)})`
    }
    return sql`${column} ${negative ? sql`not` : sql``} in (${sql.join(values.map(parameterOf))})`
  }
  if (!value) return operator === 'IS EMPTY' ? sql`${column} IS NULL` : sql`${column} IS NOT NULL`
  if (operator === '~') {
    const escaped = '%' + value.text.replace(/[!%_]/g, '!$&') + '%'
    return sql`lower(i.summary) LIKE lower(${escaped}::text COLLATE pg_catalog."pg_c_utf8") ESCAPE '!'`
  }

  let parameter: string | number = parameterOf(value)
  if (field === 'parent' && value.kind === 'uuid') column = sql`parent.id`
  const match = context.resolved.get(value)
  if (match) {
    if (field === 'priority' && operator !== '=' && operator !== '!=') {
      column = sortColumns.priority
      parameter = match.position
    } else parameter = match.id
  }
  // SQL comparison with NULL naturally excludes missing values for both = and !=.
  return sql`${column} ${comparisons[operator]} ${parameter}`
}

const positionSchema = z.strictObject({
  id: z.uuid(),
  instant: z.iso.datetime(),
  keys: z.array(z.string().nullable()),
})
type Position = z.infer<typeof positionSchema>

function seek(order: Sort[], position: Position, sortBy: (f: Field) => Fragment) {
  // For each component a null follows any non-null, regardless of direction. UUID is always ascending.
  let after = sql`i.id > ${position.id}::uuid`
  for (let index = order.length - 1; index >= 0; index--) {
    const { field, direction } = order[index]!
    const column = sortBy(field)
    const key = position.keys[index]!
    const op = direction === 'ASC' ? sql`>` : sql`<`
    after =
      key === null
        ? sql`(${column} IS NULL AND ${after})`
        : sql`(${column} ${op} ${key} OR ${column} IS NULL OR (${column} = ${key} AND ${after}))`
  }
  return after
}

type Result = {
  id: string
  key: string
  version: string
  projection: Partial<SearchRow>
  keys: (string | null)[]
}

export async function searchPlan(tx: Tx, ctx: Context, jql: string, fields: SearchField[], instant: string) {
  const query = await prepareSearch(tx, ctx, jql)
  const today = dateAt(instant, ctx.timezone)
  const predicate = compile(query.where, {
    resolved: query.resolved,
    actor: ctx,
    instant,
    sets: query.sets,
    custom: query.custom,
    today,
    midnight: dateRange(today, today, ctx.timezone).start,
  })
  const needed = new Set<SearchField>([
    ...fields,
    ...[...query.order, ...query.clauses].map((item) => item.field).filter((f) => !customField(f)),
  ])
  const sortBy = (field: Field): Fragment =>
    customField(field)
      ? customSort(ctx, query.custom, field)
      : multipleField(field)
        ? manyValues(ctx, field, false)
        : sortColumns[field]
  const terms = query.order.map(
    ({ field, direction }) => sql`${sortBy(field)} ${direction === 'ASC' ? sql`ASC` : sql`DESC`} NULLS LAST`,
  )
  return { query, predicate, terms, needed, sortBy }
}
export function projectedFields(ctx: Context, fields: SearchField[]) {
  return { projection: project(ctx, fields), sources: joins(ctx, new Set(fields)) }
}
export async function selectedIssues(tx: Tx, ctx: Context, jql: string, instant: string, project?: string) {
  const { predicate, terms, needed } = await searchPlan(tx, ctx, jql, [], instant)
  return sql`SELECT i.id,i.tenant_id,i.project_id,i.version,row_number() over(order by ${sql.join(terms)},i.id) as position
    FROM public.issues i ${joins(ctx, needed)}
    WHERE ${issueVisible(ctx)} ${project ? sql`AND i.project_id=${project}::uuid` : sql``} AND (${predicate})`
}

export async function searchIssues(
  tx: Tx,
  ctx: Context,
  secret: string,
  input: SearchInput,
  now: Date = new Date(),
): Promise<Page<SearchRow>> {
  const fields = checkedFields(input.fields)
  const limit = pageSize(input.limit)
  const scope = {
    tenant_id: ctx.tenant_id,
    user_id: ctx.user_id,
    access_revision: ctx.access_revision,
    query: { operation: 'search', jql: input.jql, fields, limit, timezone: ctx.timezone },
  }
  let position: Position | undefined
  if (input.cursor !== undefined) {
    const parsed = positionSchema.safeParse(decodeCursor(secret, scope, input.cursor))
    if (!parsed.success) throw new Problem('CURSOR_INVALID')
    position = parsed.data
  }
  const instant = position?.instant ?? now.toISOString()
  const { query, predicate, terms, needed, sortBy } = await searchPlan(tx, ctx, input.jql, fields, instant)
  if (position && position.keys.length !== query.order.length) throw new Problem('CURSOR_INVALID')
  // Use database text for opaque sort positions to preserve all PostgreSQL timestamp microseconds.
  const keyParts = query.order.map(({ field }) => sql`(${sortBy(field)})::text`)
  const { rows } = await sql<Result>`
    SELECT i.id, i.key, i.version, ${project(ctx, fields)} AS projection, ARRAY[${sql.join(keyParts)}] AS keys
    FROM issues i ${joins(ctx, needed)}
    WHERE ${issueVisible(ctx)} AND (${predicate}) ${position ? sql`AND ${seek(query.order, position, sortBy)}` : sql``}
    ORDER BY ${sql.join(terms)}, i.id ASC
    LIMIT ${limit + 1}
  `.execute(tx)
  const page = pageResult(rows, limit, (last) =>
    encodeCursor(secret, scope, { instant, id: last.id, keys: last.keys }),
  )
  return {
    ...page,
    data: page.data.map(({ id, key, version, projection }) => ({
      ...projection,
      id,
      key,
      version: Number(version),
    })),
  }
}
