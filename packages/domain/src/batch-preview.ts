import { randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import type { BatchDiff, BatchEdit, BatchInput, BatchOptions } from '../../contracts/src/batches.js'
import type { PlannedRow } from '../../db/src/batch-schema.js'
import type { Tx } from '../../db/src/index.js'
import { lockAccess } from './access.js'
import { storeBatch } from './batch-store.js'
import type { Context } from './context.js'
import { checkVersion, Problem, invalid } from './errors.js'
import { lockProject, editDiff, prepareEdit, type EditIssue } from './issues.js'
import { lifecycleGroup } from './lifecycle.js'
import { issueVisible, requireProject } from './permissions.js'
import { selectedIssues } from './search.js'
import { transitionPreview, listTransitions } from './transitions.js'

type Selection = { id: string; version: number }
export type Source = {
  id: string
  version: string
  parent_id: string | null
  level: number
  project_id: string
  workflow_version_id: string
  scheme_version_id: string
  archived_at: Date | null
  type_id: string
  status_id: string
  key: string
  status_name: string
}
export async function batchSources(tx: Tx, ctx: Context, ids: string[], archived = false) {
  const { rows } =
    await sql<Source>`select i.id,i.version,i.parent_id,t.level,i.project_id,i.workflow_version_id,
  b.scheme_version_id,i.archived_at,i.type_id,i.status_id,i.key,st.name as status_name
  from public.issues i join public.issue_types t on t.tenant_id=i.tenant_id and t.id=i.type_id
  join public.statuses st on st.tenant_id=i.tenant_id and st.id=i.status_id
  join public.scheme_bindings b on b.tenant_id=i.tenant_id and b.project_id=i.project_id and b.type_id=i.type_id and b.active
  where i.id=any(${ids}::uuid[]) and ${issueVisible(ctx, 'i', !archived)}`.execute(tx)
  return new Map(rows.map((r) => [r.id, r]))
}
async function selection(tx: Tx, ctx: Context, pick: BatchInput['selection']): Promise<Selection[]> {
  if ('issues' in pick) return pick.issues.map((row) => ({ id: row.id.toLowerCase(), version: row.version }))
  const query = await selectedIssues(tx, ctx, pick.jql, new Date().toISOString())
  const { rows } =
    await sql<Selection>`select id,version::float8 from (${query}) matches order by position limit 1001`.execute(
      tx,
    )
  if (!rows.length || rows.length > 1000) invalid('selection', 'BATCH_SIZE')
  return rows
}

export function baseRow(source: Source | undefined, group_id: string, root = true): PlannedRow {
  return {
    group_id,
    root,
    project_id: source?.project_id ?? null,
    issue_id: source?.id ?? null,
    expected_version: source?.version ?? null,
    workflow_version_id: source?.workflow_version_id ?? null,
    scheme_version_id: source?.scheme_version_id ?? null,
    command: null,
    preview: null,
  }
}
export function diff(
  before: BatchDiff['before'],
  after: BatchDiff['after'],
  access_change: BatchDiff['access_change'] = 'UNCHANGED',
): BatchDiff {
  return { before, after, access_change, lost_fields: [] }
}
export function combineList(current: string[], input: NonNullable<BatchEdit['labels']>) {
  const normalize = (v: string) => v.normalize('NFC').toLowerCase()
  if (input.mode === 'REPLACE') return input.values
  const requested = new Set(input.values.map(normalize))
  if (input.mode === 'REMOVE') return current.filter((v) => !requested.has(normalize(v)))
  const exists = new Set(current.map(normalize))
  return current.concat(input.values.filter((v) => !exists.has(normalize(v))))
}
async function patch(tx: Tx, id: string, { labels, component_ids, ...fields }: BatchEdit) {
  const command: EditIssue = { ...fields }
  if (labels) {
    const items = await tx
      .selectFrom('issue_labels')
      .select('label')
      .where('issue_id', '=', id)
      .orderBy('label')
      .execute()
    command.labels = combineList(
      items.map((r) => r.label),
      labels,
    )
  }
  if (component_ids) {
    const items = await tx
      .selectFrom('issue_components')
      .select('component_id')
      .where('issue_id', '=', id)
      .orderBy('position')
      .execute()
    command.component_ids = combineList(
      items.map((r) => r.component_id),
      component_ids,
    )
  }
  return command
}
// Tenant lock already taken. Fetch the authorized rows once, not one
// round-trip per task for every project-level check.
async function editSnapshots(tx: Tx, ctx: Context, sources: Map<string, Source>) {
  const permissions = new Map<string, string[]>()
  const projects = [...new Set([...sources.values()].map((row) => row.project_id))].sort()
  for (const project of projects) {
    await lockProject(tx, ctx, project)
    permissions.set(project, (await requireProject(tx, ctx, project)).permissions)
  }
  const items = await tx
    .selectFrom('issues as i')
    .selectAll('i')
    .where(sql<boolean>`i.id=any(${[...sources.keys()]}::uuid[])`)
    .where(issueVisible(ctx))
    .execute()
  const custom = await tx
    .selectFrom('custom_fields')
    .where('active', '=', true)
    .select('id')
    .executeTakeFirst()
  return new Map(
    items.map((row) => [
      row.id,
      { row, permissions: permissions.get(row.project_id)!, emptyScreen: !custom },
    ]),
  )
}
async function planGroup(
  tx: Tx,
  ctx: Context,
  input: BatchInput,
  source: Source,
  group_id: string,
  requested: Map<string, number>,
  edits?: Awaited<ReturnType<typeof editSnapshots>>,
): Promise<PlannedRow[]> {
  const { id } = source
  const version = Number(source.version)
  const template = baseRow(source, group_id)
  if (input.operation === 'ARCHIVE' || input.operation === 'DELETE') {
    const remove = input.operation === 'DELETE'
    const group = await lifecycleGroup(tx, ctx, id, remove ? 'delete' : 'archive', version)
    const metadata =
      group.length === 1
        ? new Map([[id, source]])
        : await batchSources(
            tx,
            ctx,
            group.map((i) => i.id),
            true,
          )
    return group.map((row) => {
      const origin = metadata.get(row.id)
      if (!origin) throw new Problem('WORKFLOW_CHANGED')
      if (requested.has(row.id)) checkVersion(row.version, requested.get(row.id))
      return {
        ...baseRow(origin, group_id, row.id === id),
        command: {},
        preview: diff(
          { state: row.archived_at ? 'ARCHIVED' : 'ACTIVE' },
          { state: remove ? 'TRASH' : 'ARCHIVED' },
          'HIDDEN',
        ),
      }
    })
  }
  if (input.operation === 'TRANSITION') {
    const mappings = input.parameters.transitions.filter(
      (c) => c.workflow_version_id.toLowerCase() === source.workflow_version_id,
    )
    const mapping =
      mappings.find((c) => c.from_status_id?.toLowerCase() === source.status_id) ??
      mappings.find((c) => !c.from_status_id)
    if (!mapping) throw new Problem('WORKFLOW_CHANGED')
    const { transition_id, fields, comment } = mapping
    const command = { transition_id, fields, comment }
    const { before, after } = await transitionPreview(tx, ctx, id, command, version)
    return [{ ...template, command, preview: diff(before, after) }]
  }
  const command = input.operation === 'EDIT' ? await patch(tx, id, input.parameters) : input.parameters
  const snapshot = edits?.get(id)
  if (snapshot && !snapshot.permissions.includes('issue.edit')) throw new Problem('FORBIDDEN')
  const { before, after } = snapshot
    ? await editDiff(tx, ctx, snapshot.row, snapshot.permissions, command, snapshot.emptyScreen)
    : await prepareEdit(tx, ctx, id, command, version)
  return [
    {
      ...template,
      command,
      preview: diff(before, after, 'security_level_id' in after ? 'CHANGED' : 'UNCHANGED'),
    },
  ]
}

export async function previewBatch(tx: Tx, ctx: Context, secret: string, input: BatchInput) {
  await lockAccess(tx, ctx)
  const picks = await selection(tx, ctx, input.selection)
  const requested = new Map(picks.map((r) => [r.id, r.version]))
  const sources = await batchSources(tx, ctx, [...requested.keys()])
  const cascade = input.operation === 'ARCHIVE' || input.operation === 'DELETE'
  // A selected child belongs to its selected parent, even if the parent fails.
  const roots = picks.filter(({ id }) => {
    const source = sources.get(id)
    return !(cascade && source?.level === -1 && source.parent_id && sources.has(source.parent_id))
  })
  if (input.operation === 'TRANSITION')
    roots.sort((a, b) =>
      (sources.get(a.id)?.workflow_version_id ?? '').localeCompare(
        sources.get(b.id)?.workflow_version_id ?? '',
      ),
    )
  const edits = input.operation === 'EDIT' ? await editSnapshots(tx, ctx, sources) : undefined
  const rows: PlannedRow[] = []
  for (const pick of roots) {
    const group_id = randomUUID()
    const source = sources.get(pick.id)
    try {
      if (!source) throw new Problem('NOT_FOUND')
      checkVersion(source.version, pick.version)
      rows.push(...(await planGroup(tx, ctx, input, source, group_id, requested, edits)))
    } catch (error) {
      if (!(error instanceof Problem)) throw error
      rows.push({
        ...baseRow(source, group_id),
        state: 'FAILED',
        expected_version: String(pick.version),
        error_code: error.errors?.[0]?.code ?? error.code,
      })
      if (cascade && source)
        for (const dependent of sources.values())
          if (dependent.level === -1 && dependent.parent_id === pick.id)
            rows.push({
              ...baseRow(dependent, group_id, false),
              state: 'SKIPPED',
              error_code: 'PARENT_FAILED',
            })
    }
    if (rows.length > 1000) invalid('selection', 'BATCH_SIZE')
  }
  return storeBatch(tx, ctx, secret, input.operation, rows)
}

export async function batchOptions(
  tx: Tx,
  ctx: Context,
  request: BatchInput['selection'],
): Promise<BatchOptions> {
  const picks = await selection(tx, ctx, request)
  const sources = await batchSources(
    tx,
    ctx,
    picks.map((r) => r.id),
  )
  const groups = new Map<string, BatchOptions['groups'][number]>()
  const projects = new Set<string>()
  for (const row of sources.values()) {
    projects.add(row.project_id)
    const key = row.workflow_version_id + '/' + row.status_id
    const prior = groups.get(key)
    if (prior) {
      prior.count++
      continue
    }
    const { data } = await listTransitions(tx, ctx, row.id)
    groups.set(key, {
      workflow_version_id: row.workflow_version_id,
      from_status_id: row.status_id,
      source: row.status_name,
      example: row.key,
      count: 1,
      transitions: data,
    })
  }
  return { total: picks.length, projects: [...projects], groups: [...groups.values()] }
}
