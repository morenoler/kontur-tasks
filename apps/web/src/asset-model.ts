import type {
  AssetSchemaInput,
  AssetSummary,
  AssetLinkGroup,
  AssetKind,
  AssetScalar,
  AssetInput,
  AssetPatch,
} from '../../../packages/contracts/src/assets.js'

type TypeInput = AssetSchemaInput['types'][number]
type Attribute = TypeInput['attributes'][number]
export function assetKeyValid(key: string) {
  return /^[A-Za-z][A-Za-z0-9_]{0,62}$/.test(key) && key !== 'constructor' && key !== 'prototype'
}
export function listTokens(input: string, linesOnly = false) {
  return input
    .split(linesOnly ? /\r?\n/ : /[,\s]+/)
    .map((x) => x.trim())
    .filter(Boolean)
}
const duplicate = (items: string[]) => new Set(items).size !== items.length
export function assetSchemaProblem(input: AssetSchemaInput) {
  if (
    !input.name.trim() ||
    !input.types.length ||
    input.types.some((row) => !row.name.trim() || row.attributes.some((attr) => !attr.name.trim()))
  )
    return 'missingName'
  if (!assetKeyValid(input.key) || input.link_kinds.some((key) => !assetKeyValid(key))) return 'invalidKey'
  if (input.link_kinds.length > 100 || input.types.length > 100) return 'limit'
  if (duplicate(input.link_kinds) || duplicate(input.types.map((row) => row.key))) return 'duplicateKey'
  for (const type of input.types) {
    if (!assetKeyValid(type.key) || type.attributes.some((row) => !assetKeyValid(row.key)))
      return 'invalidKey'
    if (duplicate(type.attributes.map((row) => row.key))) return 'duplicateKey'
    if (type.statuses.length > 100 || type.attributes.length > 100) return 'limit'
    if (!type.statuses.length || type.statuses.some((code) => !/^[A-Z][A-Z0-9_]{0,62}$/.test(code)))
      return 'invalidStatus'
    if (duplicate(type.statuses)) return 'duplicateValue'
    if (
      type.statuses.includes('ASSIGNED') &&
      (!type.statuses.includes('AVAILABLE') || !type.statuses.includes('REPAIR'))
    )
      return 'loanStatus'
    for (const field of type.attributes) {
      if (field.key === 'serial_number' && (!field.is_unique || field.kind !== 'TEXT')) return 'serialRule'
      if (field.options.length > 100 || field.options.some((row) => row.length > 160)) return 'limit'
      if ((field.kind === 'ENUM') !== !!field.options.length) return 'requiredOptions'
      if (duplicate(field.options)) return 'duplicateValue'
    }
  }
  return null
}
export function assetScalar(
  kind: AssetKind,
  raw: string,
  options: string[] = [],
): AssetScalar | null | undefined {
  if (!raw.trim()) return null
  switch (kind) {
    case 'NUMBER':
      return Number.isFinite(Number(raw)) ? Number(raw) : undefined
    case 'BOOLEAN':
      return raw === 'true' ? true : raw === 'false' ? false : undefined
    case 'DATE': {
      const ms = Date.parse(raw + 'T00:00:00Z')
      return /^\d{4}-\d{2}-\d{2}$/.test(raw) &&
        Number.isFinite(ms) &&
        new Date(ms).toISOString().startsWith(raw)
        ? raw
        : undefined
    }
    case 'ENUM':
      return options.includes(raw) ? raw : undefined
    default:
      return raw
  }
}
export function assetValues(fields: Attribute[], values: Record<string, string>) {
  const result: Record<string, AssetScalar> = {}
  for (const field of fields) {
    const value = assetScalar(
      field.kind,
      Object.hasOwn(values, field.key) ? values[field.key]! : '',
      field.options,
    )
    if (value === undefined || (value === null && field.required)) return null
    if (value !== null) result[field.key] = value
  }
  return result
}
export function assetDifference(before: AssetSummary, after: AssetInput, keys: string[]): AssetPatch {
  const patch: AssetPatch = {}
  if (before.asset_key !== after.asset_key) patch.asset_key = after.asset_key
  const locked = before.status === 'ASSIGNED' || before.status === 'RETIRED'
  if (!locked) {
    if (before.owner_id !== after.owner_id) patch.owner_id = after.owner_id
    if (before.status !== after.status) patch.status = after.status
    if (before.type_id !== after.type_id)
      return { ...patch, type_id: after.type_id, attributes: after.attributes }
  }
  const changed: Record<string, AssetScalar | null> = {}
  for (const key of keys) {
    const old = Object.hasOwn(before.attributes, key) ? before.attributes[key] : undefined
    const next = Object.hasOwn(after.attributes, key) ? after.attributes[key] : undefined
    if (old !== next) changed[key] = next ?? null
  }
  if (Object.keys(changed).length) patch.attributes = changed
  return patch
}

type Relation = AssetLinkGroup['edges'][number] & { from: AssetSummary }
type Vertex = { asset: AssetSummary; depth: number; links: Relation[] }
export function assetGraph(root: AssetSummary, pages: Map<string, AssetLinkGroup[]>) {
  const first: Vertex = { asset: root, depth: 0, links: [] }
  const vertices = new Map<string, Vertex>([[root.id, first]])
  const edges = new Set<string>()
  // Process only nodes reachable from the current root through currently visible pages.
  for (const node of vertices.values()) {
    for (const group of pages.get(node.asset.id) ?? []) {
      const next = vertices.get(group.asset.id) ?? { asset: group.asset, depth: node.depth + 1, links: [] }
      for (const edge of group.edges) {
        if (edges.has(edge.id)) continue
        next.links.push({ ...edge, from: node.asset })
        edges.add(edge.id)
      }
      if (next.links.length) vertices.set(next.asset.id, next)
    }
  }
  return [...vertices.values()]
}
export function assetQueryExample(type: TypeInput) {
  const conditions = ['type = ' + JSON.stringify(type.key)]
  const sample = type.statuses.includes('AVAILABLE') ? 'AVAILABLE' : type.statuses[0]
  if (sample) conditions.push('status = ' + JSON.stringify(sample))
  if (type.attributes.some((row) => row.kind === 'NUMBER' && row.key === 'ram_gb' && !row.restricted))
    conditions.push('attr.ram_gb >= 16')
  return conditions.join(' AND ')
}
