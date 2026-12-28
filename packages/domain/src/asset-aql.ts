import { sql, type RawBuilder } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { AssetAqlQuery } from '../../contracts/src/asset-aql.js'
import type { AssetSchema, AssetType, AssetKind } from '../../contracts/src/assets.js'
import { id } from '../../contracts/src/base.js'
import type { Context } from './context.js'
import { invalid } from './errors.js'
import { workDate } from './time.js'
import { paging } from './members.js'
import { assetVisible, assetLinkVisible, assetOwnerVisible, requireAssetSchema } from './asset-access.js'
import { assetsById, projectedAttributes } from './asset-read.js'
import { normalizeSerial } from './asset-values.js'
import { parseAql, type AqlTerm, type AqlLiteral, type AqlNode } from './asset-aql-parser.js'

type Column = { value: RawBuilder<unknown>; kind: AssetKind; choices?: string[] }
const mismatch = (): never => invalid('aql', 'INVALID_VALUE')
function column(types: AssetType[], field: string): Column {
  if (field === 'type') return { value: sql`v.type_key`, kind: 'ENUM', choices: types.map((t) => t.key) }
  if (field === 'status')
    return { value: sql`v.status`, kind: 'ENUM', choices: types.flatMap((t) => t.statuses) }
  if (field === 'owner') return { value: sql`v.owner_id::text`, kind: 'USER' }
  if (field === 'linked') return { value: sql`v.links`, kind: 'OBJECT' }
  const key = field.slice(5)
  const fields = types.flatMap((t) => t.attributes.filter((f) => f.key === key))
  const kind = fields[0]?.kind
  if (!kind) invalid('aql', 'UNKNOWN_FIELD')
  if (fields.some((f) => f.kind !== kind)) invalid('aql', 'AMBIGUOUS_FIELD')
  // An SQL planner may reorder boolean operands. Never cast another type's
  // text to a number, even under an explicit type guard in the same AND.
  const source = sql`(case when v.type_id=any(${types.map((t) => t.id)}::uuid[]) then v.attrs->>${key}::text end)`
  if (kind === 'NUMBER') return { kind, value: sql`${source}::numeric` }
  if (kind === 'DATE') return { kind, value: sql`${source} collate "C"` }
  if (kind === 'ENUM') return { kind, value: source, choices: fields.flatMap((f) => f.options) }
  return { kind, value: source }
}
function normalize({ kind, choices }: Column, literal: AqlLiteral, field: string) {
  const { raw } = literal
  switch (kind) {
    case 'OBJECT':
    case 'USER':
      if (!id.safeParse(raw).success) return mismatch()
      return raw.toLowerCase()
    case 'DATE':
      if (literal.kind !== 'date' && literal.kind !== 'string') return mismatch()
      try {
        return workDate(raw)
      } catch {
        return mismatch()
      }
    case 'NUMBER':
      if (literal.kind !== 'number' || Math.abs(Number(raw)) > Number.MAX_SAFE_INTEGER) return mismatch()
      return Number(raw)
    case 'BOOLEAN':
      if (literal.kind !== 'boolean') return mismatch()
      return raw
    case 'ENUM':
      if (literal.kind !== 'string' || !choices!.includes(raw)) return mismatch()
      return raw
    case 'TEXT':
      if (literal.kind !== 'string') return mismatch()
      return field === 'attr.serial_number' ? normalizeSerial(raw) : raw
  }
}
const operators = { '=': sql`=`, '!=': sql`<>`, '<': sql`<`, '<=': sql`<=`, '>': sql`>`, '>=': sql`>=` }
function narrowed(types: AssetType[], items: AqlNode[]) {
  const guards = items.filter(
    (n): n is AqlTerm => 'field' in n && n.field === 'type' && (n.op === '=' || n.op === 'IN'),
  )
  const filtered = types.filter((t) => guards.every((g) => g.values.some((l) => l.raw === t.key)))
  return filtered.length ? filtered : types
}
export function compileAql(schema: AssetSchema, node: AqlNode) {
  const keys = new Set<string>()
  const references = new Set<string>()
  function visit(n: AqlNode, types: AssetType[]): RawBuilder<boolean> {
    if (n.op === 'NOT') return sql`not (${visit(n.item, types)})`
    if ('items' in n) {
      const scope = n.op === 'AND' ? narrowed(types, n.items) : types
      return sql`(${sql.join(
        n.items.map((item) => visit(item, scope)),
        n.op === 'AND' ? sql` and ` : sql` or `,
      )})`
    }
    const { field, op } = n
    keys.add(field.startsWith('attr.') ? 'attrs' : field)
    const c = column(field === 'type' ? schema.types : types, field)
    if (op === 'EMPTY') return sql`${c.value} is null`
    if (op !== '=' && op !== '!=' && op !== 'IN' && c.kind !== 'DATE' && c.kind !== 'NUMBER')
      invalid('aql', 'INVALID_OPERATOR')
    const values = n.values.map((v) => normalize(c, v, field))
    if (c.kind === 'OBJECT') for (const v of values) references.add(String(v))
    if (field === 'linked') {
      const overlaps = sql<boolean>`(v.links && ${values}::uuid[])`
      return op === '!=' ? sql`not ${overlaps}` : overlaps
    }
    if (op === 'IN') return sql`${c.value} in (${sql.join(values)})`
    return sql`${c.value} ${operators[op]} ${values[0]}`
  }
  const predicate = visit(node, schema.types)
  return { predicate, keys, references: [...references] }
}
export async function searchAssets(tx: Tx, actor: Context, secret: string, body: AssetAqlQuery) {
  const schema = await requireAssetSchema(tx, actor, body.schema_id)
  const { predicate, keys, references } = compileAql(schema, parseAql(body.aql))
  if (references.length) {
    const visible = await tx
      .selectFrom('assets as a')
      .select('a.id')
      .where(assetVisible(actor))
      .where('a.id', 'in', references)
      .execute()
    if (visible.length !== references.length) invalid('aql', 'UNKNOWN_REFERENCE')
  }
  const page = paging(actor, secret, 'asset.search', { ...body, schema_version: schema.version })
  const last = page.position<{ key: string; id: string }>()
  // Missing visible neighbours produce a NULL array. SQL three-valued logic
  // keeps them out of !=, NOT IN and other negated comparisons.
  const links = sql`(select array_agg(distinct case when l.source_id=a.id then l.target_id else l.source_id end)
 from public.asset_links l where l.tenant_id=a.tenant_id and (l.source_id=a.id or l.target_id=a.id)
 and ${assetLinkVisible(actor)})`
  const rows = await sql<{ id: string }>`with visible as materialized (
 select a.id,a.asset_key,a.type_id,a.status,t.key as type_key,
 ${keys.has('attrs') ? projectedAttributes(actor) : sql`null`} as attrs,
 ${keys.has('owner') ? sql`case when ${assetOwnerVisible(actor)} then a.owner_id end` : sql`null`} as owner_id,
 ${keys.has('linked') ? links : sql`null`} as links
 from public.assets a join public.asset_types t on t.id=a.type_id and t.tenant_id=a.tenant_id
 where a.schema_id=${schema.id}::uuid and ${assetVisible(actor)}
 ${last ? sql`and (a.asset_key,a.id)>(${last.key},${last.id}::uuid)` : sql``}
 ) select v.id from visible v where ${predicate}
 order by v.asset_key,v.id limit ${page.size + 1}`.execute(tx)
  return page.finish(
    await assetsById(
      tx,
      actor,
      rows.rows.map((r) => r.id),
    ),
    ({ asset_key, id }) => ({ key: asset_key, id }),
  )
}
