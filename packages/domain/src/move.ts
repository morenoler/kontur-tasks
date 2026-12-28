import { createHash } from 'node:crypto'
import { sql } from 'kysely'
import type { BatchDiff, BatchMove } from '../../contracts/src/batches.js'
import type { IssueDetail } from '../../contracts/src/types.js'
import type { BatchRow, PlannedRow } from '../../db/src/batch-schema.js'
import type { Tx } from '../../db/src/index.js'
import { invalidateAccess } from './access.js'
import { gate, startApprovals } from './approval-rounds.js'
import { audit } from './audit.js'
import { baseRow, batchSources, type Source } from './batch-sources.js'
import type { Context } from './context.js'
import { checkVersion, invalid, Problem } from './errors.js'
import { saveCustom } from './issue-fields.js'
import { checkIssueRelocation } from './issue-relocation.js'
import { getIssue } from './issue-read.js'
import { saveTags } from './issue-tags.js'
import { lockProject, recordIssueChange, resolveType, validateParent } from './issues.js'
import { mapMoveFields } from './move-fields.js'
import { canonicalJson } from './pagination.js'
import { canAssign, levelVisible, requireProject } from './permissions.js'
import { saveRelease } from './release-write.js'

// Compare actual readers, not just the names of two project-local levels.
// A same-name restriction in another project may contain different groups.
async function audience(tx: Tx, ctx: Context, issue: IssueDetail, target: string, level: string | null) {
  if (issue.security_level_id && !level) invalid('security_map', 'SECURITY_MAPPING_REQUIRED')
  if (level) {
    const allowed = await tx
      .selectFrom('security_levels as l')
      .select('id')
      .where('l.project_id', '=', target)
      .where('l.id', '=', level)
      .where(levelVisible(sql`l.id`, sql`${ctx.user_id}::uuid`))
      .executeTakeFirst()
    if (!allowed) invalid('security_map', 'UNAVAILABLE')
  }
  const extra = await sql`SELECT 1 FROM public.project_access dest
    WHERE dest.project_id=${target}::uuid
      AND ${levelVisible(sql`${level}::uuid`, sql`dest.user_id`, sql`dest.roles`)}
      AND NOT EXISTS (SELECT 1 FROM public.project_access src WHERE src.project_id=${issue.project_id}::uuid
        AND src.user_id=dest.user_id AND ${levelVisible(sql`${issue.security_level_id}::uuid`, sql`src.user_id`, sql`src.roles`)})
    LIMIT 1`.execute(tx)
  if (extra.rows.length) invalid('security_map', 'READERS_WOULD_EXPAND')
}

async function members(tx: Tx, ctx: Context, root: Source, input: BatchMove) {
  const children = await tx
    .selectFrom('issues')
    .select('id')
    .where('parent_id', '=', root.id)
    .orderBy('key')
    .execute()
  if (children.length && root.level !== 0) invalid('parent_id', 'REPARENT_CHILDREN')
  if (children.length >= 1000) invalid('selection', 'BATCH_SIZE')
  const ids = [root.id, ...children.map((c) => c.id)]
  const sources = await batchSources(tx, ctx, ids)
  if (sources.size !== ids.length) invalid('selection', 'DEPENDENT_UNAVAILABLE')
  if (root.level === -1) {
    if (root.parent_id) ids.push(root.parent_id)
    if (input.parent_id) ids.push(input.parent_id)
  }
  const busy = await tx
    .selectFrom('sprint_memberships')
    .select('issue_id')
    .where('issue_id', 'in', ids)
    .where('left_at', 'is', null)
    .executeTakeFirst()
  if (busy) invalid('sprint', 'REMOVE_FROM_SPRINT')
  return [root, ...children.map((c) => sources.get(c.id)!)]
}

async function statusFor(
  tx: Tx,
  ctx: Context,
  issue: IssueDetail,
  type: Awaited<ReturnType<typeof resolveType>>,
  input: BatchMove,
) {
  const status_id = input.status_map?.[issue.status_id] ?? issue.status_id
  const { rows } =
    await sql`SELECT 1 FROM public.statuses s WHERE s.tenant_id=${ctx.tenant_id}::uuid AND s.active
    AND s.id=${status_id}::uuid AND s.category=${issue.status.category}
    AND (s.id=${type.initial_status_id}::uuid OR EXISTS (
      SELECT 1 FROM public.transitions t WHERE t.tenant_id=s.tenant_id AND t.workflow_version_id=${type.workflow_version_id}::uuid
        AND s.id IN (t.from_status_id,t.to_status_id)))`.execute(tx)
  if (!rows.length) invalid('status_map', 'NO_EQUIVALENT_STATUS')
  if (status_id !== issue.status_id && !issue.permissions.includes('issue.transition'))
    throw new Problem('FORBIDDEN')
  return status_id
}

async function prepare(
  tx: Tx,
  ctx: Context,
  input: BatchMove,
  root: Source,
  group_id: string,
  requested: Map<string, number>,
) {
  const { project_id } = input
  if (root.project_id === project_id) invalid('project_id', 'SAME_PROJECT')
  await requireProject(tx, ctx, root.project_id, 'issue.move')
  const target = await requireProject(tx, ctx, project_id, 'issue.create')
  const projects = new Map<string, Awaited<ReturnType<typeof lockProject>>>()
  for (const id of [root.project_id, project_id].sort())
    projects.set(id, await lockProject(tx, ctx, id, true))
  const project = projects.get(project_id)!
  const group = await members(tx, ctx, root, input)
  const result = []
  let rootLevel: string | null = null
  for (const source of group) {
    const { id } = source
    const main = id === root.id
    if (requested.has(id)) checkVersion(source.version, requested.get(id))
    if ((await gate(tx, source))?.approval_id) invalid('status_id', 'OPEN_APPROVAL')
    const issue = await getIssue(tx, ctx, { id })
    const type_id = input.type_map?.[issue.type_id] ?? issue.type_id
    const type = await resolveType(tx, project_id, type_id)
    await checkIssueRelocation(tx, ctx, issue, { project_id, type_id, level: type.level })
    if (type.level !== source.level || (!main && !type.parent_levels.includes(root.level)))
      invalid('type_map', 'LEVEL_MISMATCH')
    const status_id = await statusFor(tx, ctx, issue, type, input)
    const binding = await tx
      .selectFrom('scheme_bindings')
      .select('scheme_version_id')
      .where('project_id', '=', project_id)
      .where('active', '=', true)
      .where('type_id', '=', type_id)
      .executeTakeFirstOrThrow()
    if (main && issue.parent_id && input.parent_id === undefined)
      invalid('parent_id', 'PARENT_MAPPING_REQUIRED')
    const parent_id = main ? (input.parent_id ?? null) : root.id
    const parent: string | null | undefined = main
      ? await validateParent(tx, ctx, project_id, type, parent_id, id)
      : rootLevel
    const mapped = issue.security_level_id
      ? input.security_map?.[issue.security_level_id]
      : input.default_security_level_id
    if (main && issue.security_level_id && !mapped) invalid('security_map', 'SECURITY_MAPPING_REQUIRED')
    const effective: string | null =
      type.level === -1 ? (parent ?? null) : (mapped ?? project.default_security_level_id)
    if (main) rootLevel = effective
    if (mapped && mapped !== effective) invalid('security_map', 'INHERITED')
    if (
      main &&
      mapped &&
      (!target.permissions.includes('issue.set_security') ||
        !issue.permissions.includes('issue.set_security'))
    )
      throw new Problem('FORBIDDEN')
    await audience(tx, ctx, issue, project_id, effective)
    const assignee_id = input.unassign ? null : issue.assignee_id
    if (assignee_id !== issue.assignee_id && !issue.permissions.includes('issue.assign'))
      throw new Problem('FORBIDDEN')
    if (assignee_id && !(await canAssign(tx, ctx, project_id, assignee_id, effective)))
      invalid('assignee_id', 'NOT_ASSIGNABLE')
    const fields = await mapMoveFields(tx, ctx, issue, input, type_id)
    const values = {
      project_id,
      type_id,
      status_id,
      parent_id,
      assignee_id,
      workflow_version_id: type.workflow_version_id,
      security_level_id: type.level === -1 ? null : effective,
    }
    const preview: BatchDiff = {
      before: {
        project_id: issue.project_id,
        type_id: issue.type_id,
        status_id: issue.status_id,
        parent_id: issue.parent_id,
        assignee_id: issue.assignee_id,
        security_level_id: issue.security_level_id,
        ...fields.before,
      },
      after: {
        project_id,
        type_id,
        status_id,
        parent_id,
        assignee_id,
        security_level_id: effective,
        ...fields.after,
      },
      access_change: effective ? 'RESTRICTED' : 'CHANGED',
      lost_fields: fields.lost,
    }
    const row: PlannedRow = {
      ...baseRow(source, group_id, main),
      command: {
        ...binding,
        fingerprint: createHash('sha256')
          .update(canonicalJson({ preview, workflow: values.workflow_version_id }))
          .digest('hex'),
        ...(main ? { input } : {}),
      },
      preview,
    }
    result.push({ row, fields, values, preview, id })
  }
  return { project, result }
}

export async function previewMove(
  tx: Tx,
  ctx: Context,
  input: BatchMove,
  root: Source,
  group_id: string,
  requested: Map<string, number>,
) {
  return (await prepare(tx, ctx, input, root, group_id, requested)).result.map((r) => r.row)
}
export async function executeMove(
  tx: Tx,
  ctx: Context,
  source: Source,
  root: BatchRow,
  group: BatchRow[],
  expected: Map<string, number>,
) {
  const input = root.command!.input as BatchMove
  const { project, result } = await prepare(tx, ctx, input, source, root.group_id, expected)
  if (result.length !== group.length) throw new Problem('STALE_VERSION')
  for (const { id, row } of result) {
    const saved = group.find((r) => r.issue_id === id)
    if (!saved) throw new Problem('STALE_VERSION')
    if (
      saved.command!.scheme_version_id !== row.command!.scheme_version_id ||
      saved.command!.fingerprint !== row.command!.fingerprint
    )
      throw new Problem('WORKFLOW_CHANGED')
  }
  // The children retain their parent UUID. The reference is checked as soon
  // as all rows are in the destination, inside the worker's group savepoint.
  await sql`SET CONSTRAINTS public.issues_local_parent DEFERRED`.execute(tx)
  const affected = new Set<string>()
  let number = BigInt(project.next_number)
  for (const { id, fields, values, preview } of result) {
    const key = project.key + '-' + number++
    const previous = await tx
      .updateTable('issue_keys')
      .set({ is_current: false, version: sql<string>`version+1`, updated_at: sql<Date>`clock_timestamp()` })
      .where('issue_id', '=', id)
      .where('is_current', '=', true)
      .returning('key')
      .executeTakeFirstOrThrow()
    await tx
      .insertInto('issue_keys')
      .values({ tenant_id: ctx.tenant_id, issue_id: id, key, is_current: true })
      .execute()
    await tx.deleteFrom('issue_components').where('issue_id', '=', id).execute()
    await tx.deleteFrom('issue_releases').where('issue_id', '=', id).execute()
    await tx.deleteFrom('issue_field_values').where('issue_id', '=', id).execute()
    const changed = await tx
      .updateTable('issues')
      .set({ ...values, key, version: sql<string>`version+1`, updated_at: sql<Date>`clock_timestamp()` })
      .where('id', '=', id)
      .returning(['id', 'version'])
      .executeTakeFirstOrThrow()
    await saveTags(tx, ctx, project.id, id, fields.tags)
    await saveCustom(tx, ctx, id, fields.custom)
    for (const rel of [...fields.before.fix_ids, ...fields.before.affects_ids]) affected.add(rel)
    for (const [kind, ids] of [
      ['FIX', fields.fix_ids],
      ['AFFECTS', fields.affects_ids],
    ] as const) {
      if (ids.length)
        await tx
          .insertInto('issue_releases')
          .values(
            ids.map((release_id) => ({
              tenant_id: ctx.tenant_id,
              project_id: project.id,
              issue_id: id,
              kind,
              release_id,
            })),
          )
          .execute()
      for (const rel of ids) affected.add(rel)
    }
    await startApprovals(tx, ctx, { issue: id })
    await recordIssueChange(
      tx,
      ctx,
      changed,
      'issue.moved',
      { ...preview.before, key: previous.key },
      { ...preview.after, key },
      { project_id: project.id },
    )
    await audit(tx, ctx, {
      target_type: 'issue',
      target_id: id,
      action: 'issue.moved',
      changes: {
        previous_key: previous.key,
        key,
        access_change: preview.access_change,
        lost_fields: fields.lost.length,
      },
    })
  }
  await sql`SET CONSTRAINTS public.issues_local_parent IMMEDIATE`.execute(tx)
  await tx
    .updateTable('projects')
    .set({ next_number: String(number) })
    .where('id', '=', project.id)
    .execute()
  for (const release of [...affected].sort()) await saveRelease(tx, ctx, release, 'membership')
  await invalidateAccess(tx, ctx)
}
