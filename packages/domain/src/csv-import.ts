import type { ImportedFile, SourceKind } from '../../contracts/src/source-import.js'
import { normalizeImport } from './source-import.js'
import { createHash, randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import type { BatchDiff, ImportCsv } from '../../contracts/src/batches.js'
import { arrangeCsv, CsvError, type CsvRecord } from '../../contracts/src/csv.js'
import type { ProjectDetail } from '../../contracts/src/types.js'
import type { BatchRow, PlannedRow } from '../../db/src/batch-schema.js'
import type { Tx } from '../../db/src/index.js'
import { lockAccess } from './access.js'
import { baseRow, batchSources, type Source } from './batch-sources.js'
import { storeBatch } from './batch-store.js'
import type { Context } from './context.js'
import { createValues, csvValues, editValues } from './csv-fields.js'
import { checkVersion, invalid, Problem } from './errors.js'
import { getIssue } from './issue-read.js'
import {
  createIssue,
  editIssue,
  lockProject,
  prepareCreation,
  prepareEdit,
  resolveType,
  type CreateIssue,
  type EditIssue,
} from './issues.js'
import { canonicalJson } from './pagination.js'
import { requireProject } from './permissions.js'
import { getProject } from './projects.js'

type Parent = { id: string | null; level: number; security_level_id: string | null }
type Stage = {
  save?: () => Promise<string>
  command: Command
  parent: Parent
  changes: BatchDiff
  workflow_version_id: string
  scheme_version_id: string
}
type Origin = { source: SourceKind; connection_id: string; external_id: string }
type Command = {
  origin?: Origin
  key?: string
  type_id: string
  update?: EditIssue
  create?: CreateIssue
  fingerprint?: string
}
type Project = Awaited<ReturnType<typeof lockProject>>

function readFile(input: ImportCsv) {
  try {
    return arrangeCsv(input.csv, input.delimiter, input.mapping)
  } catch (error) {
    if (error instanceof CsvError) invalid(error.row ? 'csv.' + error.row : 'csv', error.code)
    throw error
  }
}
function stamp(stage: Stage) {
  return createHash('sha256').update(canonicalJson(stage.changes)).digest('hex')
}
function describe(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  parent?: number | null,
  restricted = false,
): BatchDiff {
  return {
    before,
    after: { ...after, ...(parent ? { parent_row: parent } : {}) },
    lost_fields: [],
    access_change: restricted ? 'RESTRICTED' : 'UNCHANGED',
  }
}
async function creation(
  tx: Tx,
  ctx: Context,
  project: Project,
  permissions: string[],
  command: Command,
  parent?: Parent,
  index?: number | null,
): Promise<Stage> {
  if (!permissions.includes('issue.create')) throw new Problem('FORBIDDEN')
  const { input, priority_id, type, tags, custom, save } = await prepareCreation(
    tx,
    ctx,
    project,
    command.create!,
    permissions,
    undefined,
    parent,
  )
  const { scheme_version_id } = type
  const security_level_id =
    type.level === -1 ? (parent?.security_level_id ?? null) : (input.security_level_id ?? null)
  const after = { ...input, priority_id, status_id: type.initial_status_id, security_level_id, ...tags.after }
  // Match all defaults again at execution. Off-screen defaults must never
  // appear in a preview or be used as column mappings.
  command.fingerprint = createHash('sha256').update(canonicalJson(custom.after)).digest('hex')
  return {
    save,
    parent: { level: type.level, id: null, security_level_id },
    command,
    workflow_version_id: type.workflow_version_id,
    scheme_version_id,
    changes: describe({}, after, index, !!security_level_id),
  }
}

async function update(
  tx: Tx,
  ctx: Context,
  source: Source,
  command: Command,
  parent?: Parent,
  index?: number | null,
): Promise<Stage> {
  const issue = await getIssue(tx, ctx, { id: source.id })
  const type = await resolveType(tx, source.project_id, source.type_id)
  if (parent) {
    if (!type.parent_levels.includes(parent.level) || type.level >= parent.level)
      invalid('parent', 'INVALID_PARENT')
    // Editing a hierarchy is not a way to change a subtask's security.
    if (type.level === -1 && issue.security_level_id !== parent.security_level_id)
      invalid('parent', 'SECURITY_CHANGE')
  }
  if (!issue.permissions.includes('issue.edit')) throw new Problem('FORBIDDEN')
  const { before, after } = Object.keys(command.update!).length
    ? await prepareEdit(tx, ctx, source.id, command.update!, issue.version)
    : { before: {} as Record<string, unknown>, after: {} }
  if (parent && issue.parent_id) before.parent_id = issue.parent_id
  return {
    command,
    workflow_version_id: source.workflow_version_id,
    scheme_version_id: source.scheme_version_id,
    parent: { level: type.level, id: source.id, security_level_id: issue.security_level_id },
    changes: describe(before, after, index),
  }
}

async function prepare(
  tx: Tx,
  ctx: Context,
  settings: ImportCsv,
  project: Project,
  info: ProjectDetail,
  record: CsvRecord,
  source: Source | undefined,
  registered: boolean,
  parent?: Parent,
) {
  const { values } = record
  const key = values.key || undefined
  if (!source && key && settings.mode === 'UPSERT' && !settings.create_unknown) invalid('key', 'UNKNOWN_KEY')
  if (registered && (!source || source.project_id !== project.id)) invalid('key', 'KEY_UNAVAILABLE')
  if (source && settings.mode === 'CREATE') invalid('key', 'KEY_EXISTS')
  const { changes, type_id, status_id } = csvValues(info, values)
  if (source) {
    if (type_id && type_id !== source.type_id) invalid('type', 'CONVERSION_REQUIRED')
    if (status_id && status_id !== source.status_id) invalid('status', 'TRANSITION_REQUIRED')
    return update(
      tx,
      ctx,
      source,
      { key, type_id: source.type_id, update: editValues(changes) },
      parent,
      record.parent,
    )
  }
  const create = createValues(changes, type_id ?? settings.default_type_id)
  const stage = await creation(
    tx,
    ctx,
    project,
    info.permissions,
    { key, type_id: create.type_id, create },
    parent,
    record.parent,
  )
  if (status_id && status_id !== stage.changes.after.status_id) invalid('status', 'TRANSITION_REQUIRED')
  return stage
}

export async function previewCsv(tx: Tx, ctx: Context, secret: string, request: ImportCsv | ImportedFile) {
  await lockAccess(tx, ctx)
  const info = await getProject(tx, ctx, request.project_id)
  const project = await lockProject(tx, ctx, info.id, true)
  const imported = 'source' in request ? normalizeImport(request, info) : null
  const input: ImportCsv =
    'source' in request
      ? {
          project_id: info.id,
          mode: 'UPSERT',
          csv: '',
          delimiter: ',',
          mapping: {},
          default_type_id: request.default_type_id,
        }
      : request
  const records = imported?.records ?? readFile(input)
  let origin: Omit<Origin, 'external_id'> | undefined
  if (imported) {
    const { source, origin: name } = imported.report
    await sql`insert into public.import_origins (tenant_id,project_id,source,name)
       values(${ctx.tenant_id}::uuid,${info.id}::uuid,${source},${name}) on conflict do nothing`.execute(tx)
    const {
      rows: [current],
    } = await sql<{
      id: string
    }>`select id from public.import_origins where project_id=${info.id}::uuid and source=${source} and name=${name}`.execute(
      tx,
    )
    origin = { source, connection_id: current!.id }
    const mappings = await sql<{
      external_id: string
      key: string | null
    }>`select m.external_id,i.key from public.import_mappings m
      left join public.issues i on i.tenant_id=m.tenant_id and i.id=m.issue_id and i.project_id=${info.id}::uuid
      where m.connection_id=${origin.connection_id}::uuid and m.source=${source}
        and m.external_id=any(${records.map((r) => r.values.external_id!)}::text[])`.execute(tx)
    const saved = new Map(mappings.rows.map((r) => [r.external_id, r.key]))
    for (const row of records) {
      const ext = row.values.external_id!
      if (!saved.has(ext)) continue
      const key = saved.get(ext)
      if (!key) invalid('file.' + row.index, 'KEY_UNAVAILABLE')
      // Reusing a mapping is read-only. Never overwrite local edits, even
      // when the same archive is supplied by another operator.
      row.values = { key, external_id: ext }
    }
  }
  const keys = records.flatMap((r) => (r.values.key ? [r.values.key] : []))
  const directory = await tx
    .selectFrom('issue_keys')
    .select(['key', 'issue_id'])
    .where(sql<boolean>`key=any(${keys}::text[])`)
    .execute()
  const known = new Map(directory.map((r) => [r.key, r.issue_id]))
  const ids = directory.flatMap((r) => (r.issue_id ? [r.issue_id] : []))
  const visible = await batchSources(tx, ctx, ids)
  const parents = new Map<number, Parent>()
  const seen = new Set<string>()
  const rows: PlannedRow[] = []
  const titlesOnly = input.default_type_id && Object.keys(input.mapping).length === 1 && input.mapping.summary
  let template: Stage | undefined
  for (const [n, record] of records.entries()) {
    const key = record.values.key ?? ''
    const source = visible.get(known.get(key) ?? '')
    if (source && seen.has(source.id)) invalid('csv.' + record.index, 'DUPLICATE_KEY')
    if (source) seen.add(source.id)
    const row: PlannedRow = {
      ...baseRow(source, randomUUID()),
      project_id: project.id,
      execution_order: n + 1,
      parent_row: record.parent,
    }
    rows[record.index - 1] = row
    const parent = record.parent ? parents.get(record.parent) : undefined
    if (record.parent && !parent) {
      row.state = 'SKIPPED'
      row.error_code = 'PARENT_FAILED'
      continue
    }
    try {
      // Only the title varies. Resolve type, visibility and other defaults once under
      // the same project lock. Parse each title and revalidate every row on execution.
      let stage: Stage
      if (titlesOnly && template) {
        const create = createValues({ summary: record.values.summary }, input.default_type_id)
        stage = {
          ...template,
          command: { ...template.command, create },
          changes: { ...template.changes, after: { ...template.changes.after, summary: create.summary } },
        }
      } else {
        stage = await prepare(tx, ctx, input, project, info, record, source, known.has(key), parent)
        if (titlesOnly) template = stage
      }
      row.workflow_version_id = stage.workflow_version_id
      row.scheme_version_id = stage.scheme_version_id
      if (imported && source) imported.report.existing++
      row.command = {
        ...stage.command,
        preview_hash: stamp(stage),
        ...(origin ? { origin: { ...origin, external_id: record.values.external_id } } : {}),
      }
      row.preview = stage.changes
      parents.set(record.index, stage.parent)
    } catch (error) {
      if (!(error instanceof Problem)) throw error
      row.state = 'FAILED'
      row.error_code = error.errors?.[0]?.code ?? error.code
    }
  }
  return storeBatch(tx, ctx, secret, 'IMPORT', rows, {
    destination: project.id,
    mode: input.mode,
    ...(imported ? { source_report: imported.report } : {}),
  })
}

async function checkParent(tx: Tx, ctx: Context, row: BatchRow) {
  if (!row.parent_row) return
  const previous = await tx
    .selectFrom('batch_rows')
    .select(['state', 'issue_id', 'result_version'])
    .where('plan_id', '=', row.plan_id)
    .where('row_number', '=', row.parent_row)
    .executeTakeFirstOrThrow()
  if (previous.state !== 'SUCCEEDED' || !previous.issue_id) invalid('parent', 'PARENT_FAILED')
  const source = (await batchSources(tx, ctx, [previous.issue_id])).get(previous.issue_id)
  if (!source || source.project_id !== row.project_id || source.version !== previous.result_version)
    invalid('parent', 'PARENT_FAILED')
  const issue = await getIssue(tx, ctx, { id: source.id })
  return { id: source.id, level: source.level, security_level_id: issue.security_level_id }
}
export async function importRecord(tx: Tx, ctx: Context, row: BatchRow) {
  const project = await lockProject(tx, ctx, row.project_id!, true)
  const parent = await checkParent(tx, ctx, row)
  const command = { ...row.command! } as Command & { preview_hash: string }
  const origin = command.origin
  if (origin) {
    const {
      rows: [current],
    } = await sql<{ issue_id: string | null }>`select issue_id from public.import_mappings
      where source=${origin.source} and connection_id=${origin.connection_id}::uuid and external_id=${origin.external_id}`.execute(
      tx,
    )
    if (current ? !current.issue_id || current.issue_id !== row.issue_id : !!row.issue_id)
      invalid('external_id', 'MAPPING_CHANGED')
  }
  const parentRef = parent && !(origin && row.issue_id) ? { parent_id: parent.id } : {}
  if (command.key) {
    const current = await tx
      .selectFrom('issue_keys')
      .select('issue_id')
      .where('key', '=', command.key)
      .executeTakeFirst()
    if ((row.issue_id && current?.issue_id !== row.issue_id) || (!row.issue_id && current))
      invalid('key', 'KEY_CHANGED')
  }
  let stage: Stage
  if (row.issue_id) {
    const source = (await batchSources(tx, ctx, [row.issue_id])).get(row.issue_id)
    if (!source || source.project_id !== project.id) throw new Problem('NOT_FOUND')
    checkVersion(source.version, Number(row.expected_version))
    stage = await update(tx, ctx, source, command, parent, row.parent_row)
  } else {
    const grant = await requireProject(tx, ctx, project.id, 'issue.create')
    stage = await creation(tx, ctx, project, grant.permissions, command, parent, row.parent_row)
  }
  if (
    stage.scheme_version_id !== row.scheme_version_id ||
    stage.workflow_version_id !== row.workflow_version_id ||
    command.fingerprint !== row.command!.fingerprint ||
    stamp(stage) !== command.preview_hash
  )
    throw new Problem('WORKFLOW_CHANGED')
  const changes = { ...command.update, ...parentRef }
  const saved = row.issue_id
    ? Object.keys(changes).length
      ? await editIssue(tx, ctx, row.issue_id, changes, Number(row.expected_version))
      : await getIssue(tx, ctx, { id: row.issue_id })
    : stage.save && !parent && !stage.changes.after.security_level_id
      ? { id: await stage.save(), version: 1 }
      : await createIssue(tx, ctx, project.id, { ...command.create!, ...parentRef })
  if (origin && !row.issue_id) {
    const inserted =
      await sql`insert into public.import_mappings (tenant_id,source,connection_id,external_id,issue_id)
      values(${ctx.tenant_id}::uuid,${origin.source},${origin.connection_id}::uuid,${origin.external_id},${saved.id}::uuid)
      on conflict do nothing returning id`.execute(tx)
    if (!inserted.rows.length) invalid('external_id', 'MAPPING_CHANGED')
  }
  await tx
    .updateTable('batch_rows')
    .set({ issue_id: saved.id, result_version: String(saved.version) })
    .where('id', '=', row.id)
    .execute()
}
