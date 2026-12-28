import type { BatchMove } from '../../contracts/src/batches.js'
import type { FieldValue } from '../../contracts/src/fields.js'
import type { IssueDetail } from '../../contracts/src/types.js'
import type { Tx } from '../../db/src/index.js'
import type { Context } from './context.js'
import { invalid, Problem } from './errors.js'
import { fieldRules, historyKey, validateCustom } from './issue-fields.js'
import { prepareTags } from './issue-tags.js'

function mappedIds(
  rows: { id: string; name: string }[],
  map: Record<string, string | null> = {},
  field: string,
  lost: string[],
) {
  const result = new Set<string>()
  for (const row of rows) {
    const next = map[row.id]
    if (next === undefined) invalid(field, 'MAPPING_REQUIRED')
    if (next === null) lost.push(row.name)
    else if (result.has(next)) invalid(field, 'DUPLICATE_MAPPING')
    else result.add(next)
  }
  return [...result]
}

async function customFields(
  tx: Tx,
  ctx: Context,
  issue: IssueDetail,
  input: BatchMove,
  type_id: string,
  lost: string[],
) {
  const scope = { project_id: input.project_id, type_id }
  const configured = await fieldRules(tx, ctx, scope, 'CREATE')
  const rules = new Map(configured.map((r) => [r.id, r]))
  for (const r of await fieldRules(tx, ctx, scope, 'EDIT'))
    if (!rules.has(r.id)) rules.set(r.id, { ...r, required: false })
  const stored = await tx
    .selectFrom('issue_field_values')
    .where('issue_id', '=', issue.id)
    .select('field_id')
    .orderBy('field_id')
    .execute()
  const values: Record<string, FieldValue> = {}
  const previous: Record<string, unknown> = {}
  for (const { field_id } of stored) {
    const field = issue.custom_fields.find((row) => row.id === field_id)
    if (!field || field.value === null) throw new Problem('FORBIDDEN')
    previous[historyKey(field_id)] = field.value
    const dest = input.field_map?.[field_id]
    if (dest === null) {
      lost.push(field.name)
      continue
    }
    const id = dest ?? field_id
    const rule = rules.get(id)
    if (!rule || rule.kind !== field.kind) invalid('field_map', 'MAPPING_REQUIRED')
    if (Object.hasOwn(values, id)) invalid('field_map', 'DUPLICATE_MAPPING')
    values[id] = field.value
  }
  // Refuse a move that would carry hidden values into a readable field, or
  // show a hidden default in the batch preview.
  const custom = await validateCustom(tx, ctx, scope, 'CREATE', values, [], [...rules.values()])
  if (custom.values.some((v) => !rules.get(v.id)?.readable)) throw new Problem('FORBIDDEN')
  return { custom, previous }
}
export async function mapMoveFields(
  tx: Tx,
  ctx: Context,
  issue: IssueDetail,
  input: BatchMove,
  type_id: string,
) {
  const lost: string[] = []
  const { fix, affects } = issue.releases
  if (fix.some((r) => r.state === 'RELEASED'))
    throw new Problem('CONFLICT', [{ field: 'releases', code: 'CLONE_RELEASED_FIX' }])
  if ([...fix, ...affects].some((r) => r.archived_at) || affects.some((r) => r.state === 'RELEASED'))
    invalid('release_map', 'RELEASE_LOCKED')
  const component_ids = mappedIds(issue.components, input.component_map, 'component_map', lost)
  const tags = await prepareTags(tx, ctx, input.project_id, { component_ids })
  const fix_ids = mappedIds(fix, input.release_map, 'release_map', lost)
  const affects_ids = mappedIds(affects, input.release_map, 'release_map', lost)
  const ids = [...new Set([...fix_ids, ...affects_ids])]
  if (ids.length) {
    const releases = await tx
      .selectFrom('releases')
      .select(['id', 'state'])
      .where('project_id', '=', input.project_id)
      .where('id', 'in', ids)
      .where('archived_at', 'is', null)
      .where('deleted_at', 'is', null)
      .orderBy('id')
      .forShare()
      .execute()
    if (
      releases.length !== ids.length ||
      releases.some((r) => r.state === 'RELEASED' && fix_ids.includes(r.id))
    )
      invalid('release_map', 'UNAVAILABLE')
  }
  const { custom, previous } = await customFields(tx, ctx, issue, input, type_id, lost)
  return {
    lost,
    custom: custom.values,
    tags: tags.changes,
    fix_ids,
    affects_ids,
    before: {
      component_ids: issue.components.map((c) => c.id),
      fix_ids: fix.map((r) => r.id),
      affects_ids: affects.map((r) => r.id),
      ...previous,
    },
    after: { component_ids, fix_ids, affects_ids, ...custom.after },
  }
}
