import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import {
  discoveryDate,
  type DiscoverySettings,
  type DiscoveryConfig,
  type IdeaField,
} from '../../contracts/src/discovery.js'
import type { Context } from './context.js'
import { lockAccess, accessEvent } from './access.js'
import { checkVersion, invalid } from './errors.js'
import { checkDiscoveryMembers, discoveryMember, requireDiscovery } from './discovery-access.js'

export async function discoverySettings(tx: Tx, actor: Context, project: string): Promise<DiscoveryConfig> {
  const s = await requireDiscovery(tx, actor, project)
  const types = await tx
    .selectFrom('idea_types')
    .where('project_id', '=', project)
    .select(['id', 'name', 'active'])
    .orderBy('active', 'desc')
    .orderBy('name')
    .orderBy('id')
    .execute()
  const grants = s.caps.can_manage
    ? await tx
        .selectFrom('discovery_grants as g')
        .where('g.project_id', '=', project)
        .where(discoveryMember(sql`g.project_id`, sql`g.user_id`))
        .select(['user_id', 'role', 'allow_create'])
        .orderBy('user_id')
        .execute()
    : []
  return { project_id: project, version: Number(s.version), fields: s.fields, types, grants, ...s.caps }
}

function unique(keys: string[], field: string) {
  if (new Set(keys).size !== keys.length) invalid(field, 'DUPLICATE')
}

function checkValue(def: IdeaField, value: string | number | boolean) {
  switch (def.kind) {
    case 'TEXT':
      return typeof value === 'string' && value.trim().length > 0
    case 'NUMBER':
      return typeof value === 'number' && Number.isFinite(value)
    case 'BOOLEAN':
      return typeof value === 'boolean'
    case 'DATE':
      return discoveryDate.safeParse(value).success
    case 'CHOICE':
      return typeof value === 'string' && def.options.includes(value)
  }
}

export function ideaFieldValues(
  fields: IdeaField[],
  original: Record<string, string | number | boolean>,
  changes: Record<string, string | number | boolean | null> = {},
) {
  const result = { ...original }
  for (const [key, value] of Object.entries(changes)) {
    const def = fields.find((f) => f.key === key)
    if (!def) invalid('fields.' + key, 'UNKNOWN_FIELD')
    if (value === null) delete result[key]
    else if (checkValue(def, value)) result[key] = value
    else invalid('fields.' + key, 'INVALID')
  }
  for (const field of fields)
    if (field.required && !Object.hasOwn(result, field.key)) invalid('fields.' + field.key, 'REQUIRED')
  return result
}

// Do not silently discard or reinterpret stored values. Validate all changed keys in one scan.
async function compatibleFields(tx: Tx, project: string, previous: IdeaField[], fields: IdeaField[]) {
  const conflicts = []
  for (const old of previous) {
    const current = fields.find((f) => f.key === old.key)
    if (!current || old.kind !== current.kind) conflicts.push(sql`fields ? ${old.key}`)
    else if (old.options.some((option) => !current.options.includes(option)))
      conflicts.push(
        sql`(fields ? ${old.key} and not ((fields ->> ${old.key}) = any(${current.options}::text[])))`,
      )
  }
  for (const f of fields) {
    if (f.required && !previous.some((old) => old.key === f.key && old.required))
      conflicts.push(sql`not (fields ? ${f.key})`)
  }
  if (!conflicts.length) return
  const conflict = await tx
    .selectFrom('ideas')
    .where('project_id', '=', project)
    .where(sql<boolean>`(${sql.join(conflicts, sql` or `)})`)
    .select('id')
    .limit(1)
    .executeTakeFirst()
  if (conflict) invalid('fields', 'IN_USE')
}

export async function configureDiscovery(
  tx: Tx,
  actor: Context,
  project_id: string,
  input: DiscoverySettings,
  expected?: number,
) {
  await lockAccess(tx, actor)
  const current = await requireDiscovery(tx, actor, project_id, 'manage', true)
  checkVersion(current.version, expected)
  const { types, fields, grants } = input
  const scope = { tenant_id: actor.tenant_id, project_id }
  if (!types.some((t) => t.active)) invalid('types', 'REQUIRED')
  unique(
    types.filter((t) => t.active).map((t) => t.name.toLowerCase()),
    'types',
  )
  unique(
    types.flatMap((t) => (t.id ? [t.id] : [])),
    'types',
  )
  unique(
    fields.map((f) => f.key),
    'fields',
  )
  unique(
    grants.map((g) => g.user_id),
    'grants',
  )
  await checkDiscoveryMembers(
    tx,
    project_id,
    grants.map((g) => g.user_id),
    'grants',
  )
  await compatibleFields(tx, project_id, current.fields, fields)
  const prior = await tx.selectFrom('idea_types').selectAll().where('project_id', '=', project_id).execute()
  if (types.some((t) => t.id && !prior.some((p) => p.id === t.id))) invalid('types', 'UNKNOWN')
  // A full replacement may swap two names. Release both unique slots before reassigning either.
  const changed = prior.filter((p) => {
    const next = types.find((t) => t.id === p.id)
    return next ? next.name !== p.name || next.active !== p.active : p.active
  })
  if (changed.length)
    await tx
      .updateTable('idea_types')
      .set({ active: false, version: sql`version+1`, updated_at: new Date() })
      .where(
        'id',
        'in',
        changed.map((t) => t.id),
      )
      .execute()
  for (const { id, name, active } of types) {
    if (!id)
      await tx
        .insertInto('idea_types')
        .values({ ...scope, name, active })
        .execute()
    else if (changed.some((t) => t.id === id))
      await tx.updateTable('idea_types').set({ name, active }).where('id', '=', id).execute()
  }
  await tx.deleteFrom('discovery_grants').where('project_id', '=', project_id).execute()
  if (grants.length)
    await tx
      .insertInto('discovery_grants')
      .values(grants.map((item) => ({ ...scope, ...item })))
      .execute()
  const row = await tx
    .updateTable('discovery_settings')
    .set({ fields: sql`${JSON.stringify(fields)}::jsonb`, version: sql`version+1`, updated_at: new Date() })
    .where('id', '=', current.id)
    .returning(['id', 'version'])
    .executeTakeFirstOrThrow()
  await accessEvent(tx, actor, 'discovery_settings', row, { project_id, version: Number(row.version) })
  return discoverySettings(tx, actor, project_id)
}
