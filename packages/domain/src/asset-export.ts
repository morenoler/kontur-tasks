import type { Tx } from '../../db/src/index.js'
import type { StoredJob } from '../../db/src/jobs-schema.js'
import type { AssetExport } from '../../contracts/src/asset-imports.js'
import type { AssetSummary } from '../../contracts/src/assets.js'
import type { Context } from './context.js'
import type { Grid, ExportCell } from './documents.js'
import { Problem } from './errors.js'
import { lockAssetAccess, requireAssetSchema } from './asset-access.js'
import { assetsById } from './assets.js'
import { exportColumns } from './asset-sources.js'
import { requireProject } from './permissions.js'
import { enqueue } from './job-store.js'

export async function authorizeAssetExport(tx: Tx, actor: Context, input: AssetExport) {
  await lockAssetAccess(tx, actor)
  const schema = await requireAssetSchema(tx, actor, input.schema_id)
  await requireProject(tx, actor, schema.project_id, 'data.export')
  const readable = new Set(exportColumns(schema))
  if (input.columns.some((key) => !readable.has(key))) throw new Problem('FORBIDDEN')
  return schema
}

async function selected(tx: Tx, actor: Context, input: AssetExport) {
  const schema = await authorizeAssetExport(tx, actor, input)
  const records = await assetsById(tx, actor, input.asset_ids)
  if (records.length !== input.asset_ids.length || records.some((r) => r.schema_id !== schema.id))
    throw new Problem('NOT_FOUND')
  return { schema, records }
}

// Only the selected IDs, versions and column names are retained. The generic
// export file and Sheets delivery paths both re-read the current projection.
export async function createAssetExport(tx: Tx, actor: Context, input: AssetExport) {
  const { schema, records } = await selected(tx, actor, input)
  return enqueue(
    tx,
    actor,
    'EXPORT',
    { ...input, entity: 'ASSET', schema_version: schema.version, versions: records.map((r) => r.version) },
    [schema.project_id],
  )
}

async function snapshot(tx: Tx, actor: Context, job: StoredJob) {
  const input = job.parameters as AssetExport & { schema_version: number; versions: number[] }
  const { schema, records } = await selected(tx, actor, input)
  if (schema.version !== input.schema_version || records.some((row, n) => row.version !== input.versions[n]))
    throw new Problem('CONFLICT')
  return { schema, records, input }
}
export async function prepareAssetExport(tx: Tx, actor: Context, job: StoredJob) {
  await snapshot(tx, actor, job)
  return {
    state: 'SUCCEEDED' as const,
    phase: 'FINISHED' as const,
    progress: 100,
    result_expires_at: new Date(Date.now() + 15 * 60000),
  }
}
function cell(row: AssetSummary, key: string): ExportCell {
  switch (key) {
    case 'type':
      return row.type_key
    case 'asset_key':
      return row.asset_key
    case 'status':
      return row.status
    case 'owner_id':
      return row.owner_id
    default: {
      const field = key.slice(5)
      const value = Object.hasOwn(row.attributes, field) ? row.attributes[field] : null
      return typeof value === 'boolean' ? String(value) : (value ?? null)
    }
  }
}
export async function assetExportGrid(tx: Tx, actor: Context, job: StoredJob, expires: Date) {
  const { schema, records, input } = await snapshot(tx, actor, job)
  const { columns, format, delimiter = ',' } = input
  const grid: Grid & { entity: 'asset' } = {
    entity: 'asset',
    columns,
    timezone: actor.timezone,
    rows: records.map((row) => columns.map((key) => cell(row, key))),
  }
  if (expires.getTime() <= Date.now()) throw new Problem('LINK_EXPIRED')
  return { grid, format, delimiter, projectIds: [schema.project_id], expires }
}
