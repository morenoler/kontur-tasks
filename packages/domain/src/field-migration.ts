import { randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import type { Conversion, FieldDefinition, FieldValue, FieldEstimate } from '../../contracts/src/fields.js'
import type { Tx } from '../../db/src/index.js'
import type { Context } from './context.js'
import { lockAccess } from './access.js'
import { getDefinition, manageFields, storeDefinition } from './field-admin.js'
import { historyKey, saveCustom } from './issue-fields.js'
import { recordIssueChange } from './issues.js'
import { issueVisible, permissionsFor } from './permissions.js'
import { convertValue } from './field-values.js'
import { encodeCursor, decodeCursor } from './pagination.js'
import { checkVersion, invalid, Problem } from './errors.js'

function converter(current: FieldDefinition, { kind, labels }: Conversion) {
  if (kind === current.kind) invalid('kind', 'UNCHANGED')
  const select = ['MULTI_SELECT', 'SINGLE_SELECT'].includes(kind)
  if (select && !current.options.length) {
    if (!labels || new Set(labels.map((name) => name.toLowerCase())).size !== labels.length)
      invalid('labels', 'REQUIRED')
  } else if (labels) invalid('labels', 'NOT_ALLOWED')
  const options =
    labels?.map((name) => ({ name, id: randomUUID(), active: true })) ?? (select ? current.options : [])
  const convert = (v: FieldValue) => {
    if (v === null) return null
    if (labels) {
      const choice = options.find((o) => o.name === String(v))
      if (!choice) return
      return kind === 'MULTI_SELECT' ? [choice.id] : choice.id
    }
    if (current.options.length && !select) {
      const ids = Array.isArray(v) ? v : [v]
      if (ids.length !== 1) return
      const name = current.options.find((o) => o.id === ids[0])?.name
      if (!name) return
      v = name
    }
    return convertValue(v, kind, options)
  }
  return { options, convert }
}

async function plan(
  tx: Tx,
  ctx: Context,
  project: string | null,
  id: string,
  target: Conversion,
  version?: number,
) {
  await manageFields(tx, ctx, project)
  const prior = await getDefinition(tx, project, id)
  if (version !== undefined) checkVersion(prior.version, version)
  if (!prior.active) throw new Problem('CONFLICT')
  const { options, convert } = converter(prior, target)
  // Keep inaccessible records in the scan and deny the whole operation.
  // Dropping them here would allow partial conversion or leak usage counts.
  const rows = await tx
    .selectFrom('issue_field_values as v')
    .innerJoin('issues as i', 'i.id', 'v.issue_id')
    .leftJoin('project_access as pm', (j) =>
      j.onRef('pm.project_id', '=', 'i.project_id').on('pm.user_id', '=', ctx.user_id),
    )
    .select([
      'i.id',
      'i.version',
      'i.project_id',
      'v.value',
      'pm.role',
      'pm.denies',
      'pm.allows',
      sql<boolean>`(pm.roles && f.read_roles and pm.roles && f.write_roles) and ${issueVisible(ctx)}`.as(
        'permitted',
      ),
    ])
    .innerJoin('custom_fields as f', 'f.id', 'v.field_id')
    .where('v.field_id', '=', id)
    .orderBy('i.id')
    .execute()
  if (
    rows.some(
      (r) =>
        !r.permitted ||
        !r.role ||
        !permissionsFor({ role: r.role, allows: r.allows!, denies: r.denies! }).includes('issue.edit'),
    )
  )
    throw new Problem('FORBIDDEN')
  const accesses =
    target.kind === 'USER'
      ? new Set(
          (
            await tx
              .selectFrom('project_access')
              .select(['project_id', 'user_id'])
              .where('project_id', 'in', rows.length ? [...new Set(rows.map((r) => r.project_id))] : [id])
              .execute()
          ).map((m) => m.project_id + '/' + m.user_id),
        )
      : null
  let incompatible = 0
  const changes = rows.flatMap((row) => {
    const value = convert(row.value)
    if (
      value === undefined ||
      value === null ||
      (accesses && !accesses.has(row.project_id + '/' + String(value)))
    ) {
      incompatible++
      return []
    }
    return [{ issue_id: row.id, previous: row.value, value }]
  })
  const contexts = prior.contexts.map((c) => {
    const default_value = convert(c.default_value)
    if (default_value === undefined) invalid('default_value', 'INCOMPATIBLE')
    return { ...c, default_value }
  })
  const query = {
    type: 'field-migration',
    id,
    version: prior.version,
    target: { kind: target.kind, labels: target.labels },
    versions: rows.map((r) => [r.id, r.version]),
  }
  const scope = {
    tenant_id: ctx.tenant_id,
    user_id: ctx.user_id,
    access_revision: ctx.access_revision,
    query,
  }
  const next = { ...prior, version: prior.version + 1, kind: target.kind, options, contexts }
  return { changes, count: rows.length, incompatible, scope, prior, next }
}

export async function previewField(
  tx: Tx,
  ctx: Context,
  secret: string,
  project: string | null,
  id: string,
  target: Conversion,
): Promise<FieldEstimate> {
  const { count, incompatible, scope } = await plan(tx, ctx, project, id, target)
  return { count, invalid: incompatible, preview: incompatible ? null : encodeCursor(secret, scope, true) }
}
export async function migrateField(
  tx: Tx,
  ctx: Context,
  secret: string,
  project: string | null,
  id: string,
  version: number,
  target: Conversion & { preview: string },
) {
  // All issue writers take the opposing shared lock before any issue lock.
  await lockAccess(tx, ctx)
  const { changes, incompatible, scope, prior, next } = await plan(tx, ctx, project, id, target, version)
  try {
    decodeCursor(secret, scope, target.preview)
  } catch {
    throw new Problem('CONFLICT')
  }
  if (incompatible) throw new Problem('CONFLICT')
  const saved = await storeDefinition(tx, ctx, next, prior)
  for (const { issue_id, previous, value } of changes) {
    await saveCustom(tx, ctx, issue_id, [{ id, kind: next.kind, value }])
    const row = await tx
      .updateTable('issues')
      .set({ version: sql`version+1`, updated_at: sql`clock_timestamp()` })
      .where('id', '=', issue_id)
      .returning(['id', 'version'])
      .executeTakeFirstOrThrow()
    const key = historyKey(id)
    await recordIssueChange(tx, ctx, row, 'issue.updated', { [key]: previous }, { [key]: value })
  }
  return saved
}
