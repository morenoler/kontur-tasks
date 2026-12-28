import { prepareAssetExport, assetExportGrid } from './asset-export.js'
import { Temporal } from '@js-temporal/polyfill'
import { serializeDocument, mime, type Grid, type ExportCell } from './documents.js'
import { csvCell } from '../../contracts/src/csv.js'
import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { StoredJob } from '../../db/src/jobs-schema.js'
import { csvExport, type CsvExport } from '../../contracts/src/jobs.js'
import type { Context } from './context.js'
import { issueVisible } from './permissions.js'
import { Problem } from './errors.js'
import { enqueue, ownJob } from './job-store.js'
import { prepareSearch, projectedFields, selectedIssues, type SearchRow } from './search.js'
import { audit } from './audit.js'

// data.export is never implicit in a role. It requires a grant for the
// project, including for the owner of the organization.
function exportAccess(ctx: Context) {
  return sql`select pa.project_id from public.project_access pa
  join public.projects p on p.id=pa.project_id and p.tenant_id=pa.tenant_id
  where pa.tenant_id=${ctx.tenant_id}::uuid and pa.user_id=${ctx.user_id}::uuid
   and p.archived_at is null and pa.role<>'guest'
   and 'data.export'=any(pa.allows) and not ('data.export'=any(pa.denies))`
}
export async function authorizeExport(tx: Tx, ctx: Context) {
  if (ctx.role === 'guest' || !(await sql`${exportAccess(ctx)} limit 1`.execute(tx)).rows.length)
    throw new Problem('FORBIDDEN')
}
export async function createExport(tx: Tx, ctx: Context, input: CsvExport) {
  await prepareSearch(tx, ctx, input.jql)
  return enqueue(tx, ctx, 'EXPORT', input, [])
}

export async function prepareExport(tx: Tx, ctx: Context, job: StoredJob) {
  await authorizeExport(tx, ctx)
  if (job.parameters.entity === 'ASSET') return prepareAssetExport(tx, ctx, job)
  const input = csvExport.parse(job.parameters)
  const selected = await selectedIssues(tx, ctx, input.jql, job.created_at.toISOString())
  await sql`insert into public.export_items(tenant_id,job_id,issue_id,expected_version,position)
  select q.tenant_id,${job.id}::uuid,q.id,q.version,q.position from (${selected}) q
  join (${exportAccess(ctx)}) a on a.project_id=q.project_id`.execute(tx)
  return {
    state: 'SUCCEEDED' as const,
    phase: 'FINISHED' as const,
    progress: 100,
    result_expires_at: new Date(Date.now() + 15 * 60_000),
  }
}

function value(cell: unknown, english: boolean) {
  if (Array.isArray(cell)) return cell.join(', ')
  if (!cell || typeof cell !== 'object') return String(cell ?? '')
  if ('key' in cell) return String(cell.key)
  if (english && 'name_en' in cell) return String(cell.name_en)
  return 'name' in cell ? String(cell.name) : ''
}
export async function exportGrid(tx: Tx, ctx: Context, id: string) {
  const access = await tx
    .selectFrom('tenants')
    .select('access_revision')
    .where('id', '=', ctx.tenant_id)
    .forShare()
    .executeTakeFirstOrThrow()
  const job = await ownJob(tx, ctx, id)
  if (job.kind !== 'EXPORT') throw new Problem('NOT_FOUND')
  if (job.state !== 'SUCCEEDED') throw new Problem('CONFLICT')
  if (job.access_revision !== access.access_revision || job.access_revision !== ctx.access_revision)
    throw new Problem('FORBIDDEN')
  if (!job.result_expires_at || job.result_expires_at.getTime() <= Date.now())
    throw new Problem('LINK_EXPIRED')
  await authorizeExport(tx, ctx)
  if (job.parameters.entity === 'ASSET') return assetExportGrid(tx, ctx, job, job.result_expires_at)
  const { format, columns, delimiter = ',' } = csvExport.parse(job.parameters)
  const { projection, sources } = projectedFields(ctx, columns)
  // Download only the original selection in the original order. A hidden,
  // moved or edited issue invalidates the snapshot; never return a partial file.
  const { rows } = await sql<{ id: string; key: string; project_id: string; projection: Partial<SearchRow> }>`
 select i.id,i.key,i.project_id,${projection} as projection from public.export_items e
 join public.issues i on i.id=e.issue_id and i.tenant_id=e.tenant_id and i.version=e.expected_version
 join (${exportAccess(ctx)}) a on a.project_id=i.project_id
 ${sources} where e.job_id=${id}::uuid and ${issueVisible(ctx)} order by e.position`.execute(tx)
  const total = await tx
    .selectFrom('export_items')
    .where('job_id', '=', id)
    .select((eb) => eb.fn.countAll().as('n'))
    .executeTakeFirstOrThrow()
  if (Number(total.n) !== rows.length) throw new Problem('CONFLICT')
  const timezone = ctx.timezone
  const grid: Grid = {
    columns,
    timezone,
    rows: rows.map(({ id, key, projection }) => {
      const record = { ...projection, id, key }
      return columns.map((field): ExportCell => {
        const cell = record[field]
        if (cell == null) return null
        if (typeof cell === 'number') return cell
        if (field === 'created' || field === 'updated')
          return Temporal.Instant.from(String(cell))
            .toZonedDateTimeISO(timezone)
            .toString({ timeZoneName: 'never', smallestUnit: 'second' })
        return value(cell, ctx.locale === 'en')
      })
    }),
  }
  if (job.result_expires_at.getTime() <= Date.now()) throw new Problem('LINK_EXPIRED')
  return {
    grid,
    format,
    delimiter,
    projectIds: [...new Set(rows.map((r) => r.project_id))],
    expires: job.result_expires_at,
  }
}

export async function downloadExport(tx: Tx, ctx: Context, id: string, binary = false) {
  const { grid, format, delimiter, expires } = await exportGrid(tx, ctx, id)
  if (binary === (format === 'CSV')) throw new Problem('NOT_FOUND')
  let data: Buffer, type: string
  if (format === 'CSV') {
    const lines = [grid.columns.map(csvCell).join(delimiter)]
    for (const row of grid.rows) lines.push(row.map((v) => csvCell(String(v ?? ''))).join(delimiter))
    data = Buffer.from('\ufeff' + lines.join('\r\n') + '\r\n', 'utf8')
    type = 'text/csv; charset=utf-8'
  } else {
    data = serializeDocument(grid, format)
    type = mime[format]
  }
  if (expires.getTime() <= Date.now()) throw new Problem('LINK_EXPIRED')
  await audit(tx, ctx, {
    target_type: 'job',
    target_id: id,
    action: 'job.downloaded',
    changes: { count: grid.rows.length, columns: grid.columns, format },
  })
  return {
    data,
    type,
    extension: format.toLowerCase(),
    prefix: grid.entity === 'asset' ? 'assets' : 'issues',
  }
}

export async function expireExports(tx: Tx) {
  // Delayed cleanup cannot prolong the link. Remove the manifest and
  // the original query when the result expires.
  await sql`with expired as (
   update public.jobs set parameters='{}',result_expires_at=null
   where id in (select id from public.jobs where kind='EXPORT' and result_expires_at<=now()
     order by result_expires_at limit 10 for update skip locked)
   returning id
 ) delete from public.export_items e using expired where e.job_id=expired.id`.execute(tx)
}
