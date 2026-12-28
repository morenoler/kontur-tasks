import { createHash } from 'node:crypto'
import type { IssueDetail } from '../../contracts/src/types.js'
import type { BatchDiff } from '../../contracts/src/batches.js'
import type { WorkRow } from '../../contracts/src/portfolio-work.js'
import type { Tx } from '../../db/src/index.js'
import { batchSources } from './batch-sources.js'
import type { Context } from './context.js'
import { invalid, Problem } from './errors.js'
import { getIssue } from './issue-read.js'
import { createIssue, editIssue, resolveType } from './issues.js'
import { canonicalJson } from './pagination.js'
import { planOptions } from './plan-access.js'
import { liveIssues } from './plan-sources.js'
import { assignWork, workBinding, type WorkBinding, type WorkOrigin } from './portfolio-work-map.js'
import { moveWork } from './portfolio-work-status.js'

export type WorkCommand = {
  source: WorkOrigin
  data: WorkRow
  type_id: string
  team_id: string
  status_id: string
  resolution_id?: string
  update_existing: boolean
}
export async function mappedIssue(tx: Tx, ctx: Context, project: string, cmd: WorkCommand) {
  const binding = await workBinding(tx, ctx, project, cmd.source, cmd.data)
  const previous = binding?.issue_id
    ? (await batchSources(tx, ctx, [binding.issue_id])).get(binding.issue_id)
    : undefined
  if (binding && (!previous || previous.project_id !== project)) throw new Problem('NOT_FOUND')
  return { binding, previous }
}
function describe(issue: IssueDetail, team?: string | null) {
  const {
    summary,
    type_id,
    start_date,
    due_date,
    points,
    status_id,
    resolution_id,
    assignee,
    flagged,
    priority_id,
  } = issue
  return {
    summary,
    type_id,
    start_date,
    due_date,
    points,
    status_id,
    resolution_id,
    work_assignee: assignee?.name ?? null,
    flagged,
    priority_id,
    team_id: team ?? null,
  }
}
function fields(data: WorkRow) {
  const { summary, start_date, due_date, points } = data
  return {
    summary,
    ...(start_date ? { start_date } : {}),
    ...(due_date ? { due_date } : {}),
    ...(points != null ? { points } : {}),
  }
}

// Called inside a rollback-only preview or the worker's row savepoint.
// These are normal W1/W2 commands, including field, visibility and workflow checks.
export async function runWork(
  tx: Tx,
  ctx: Context,
  project: string,
  cmd: WorkCommand,
  binding?: WorkBinding,
) {
  const { source, data, type_id, team_id, status_id, resolution_id } = cmd
  const prior = binding?.issue_id ? await getIssue(tx, ctx, { id: binding.issue_id }) : undefined
  const keep = !!prior && !cmd.update_existing
  const type = await resolveType(tx, project, keep ? prior!.type_id : type_id)
  if (type.level < 0 || type.level > 1) invalid('type_id', 'UNAVAILABLE_TYPE')
  if (prior && !keep && prior.type_id !== type_id) invalid('type_id', 'CONVERSION_REQUIRED')
  const options = await planOptions(tx, ctx)
  const team = options.teams.find((t) => t.id === team_id)
  if (!team?.board_id) throw new Problem('NOT_FOUND')
  if (binding?.team_id && !options.teams.some((t) => t.id === binding.team_id)) throw new Problem('NOT_FOUND')
  const issue = prior
    ? keep
      ? prior
      : await editIssue(tx, ctx, prior.id, fields(data), prior.version)
    : await createIssue(tx, ctx, project, { type_id, ...fields(data) })
  const result = await moveWork(
    tx,
    ctx,
    issue,
    type.workflow_version_id,
    keep ? issue.status_id : status_id,
    resolution_id,
  )
  const saved = result.issue
  if (!keep) {
    const live = await liveIssues(tx, ctx, [issue.id], [project], options)
    if (!live.visible.get(issue.id)?.dependencies.team_ids.includes(team_id))
      invalid('team_id', 'NOT_ON_TEAM_BOARD')
    await assignWork(tx, ctx, source, data, issue.id, team_id, binding)
  }
  const before = prior ? describe(prior, binding?.team_id) : {}
  const after = describe(saved, keep ? binding?.team_id : team_id)
  const preview: BatchDiff = {
    before,
    after: {
      ...after,
      external_id: data.external_id,
      work_action: keep ? 'KEEP' : prior ? 'UPDATE' : 'CREATE',
      ...(result.path.length ? { transition_path: result.path } : {}),
    },
    access_change: !prior && saved.security_level_id ? 'RESTRICTED' : 'UNCHANGED',
    lost_fields: [],
  }
  // A new issue's generated UUID, number and timestamps can legitimately differ.
  const stamp = createHash('sha256')
    .update(
      canonicalJson({
        preview,
        steps: result.steps,
        level: saved.security_level_id,
        assignee: saved.assignee_id,
        assignment: binding?.revision,
        custom: saved.custom_fields,
        team: team.name,
        board: team.board_id,
      }),
    )
    .digest('hex')
  return {
    saved,
    preview,
    stamp,
    workflow_version_id: type.workflow_version_id,
    scheme_version_id: type.scheme_version_id,
  }
}
