import { sql } from 'kysely'
import type { DerivedIssue, SplitInput } from '../../contracts/src/issues.js'
import type { IssueDetail } from '../../contracts/src/types.js'
import type { Tx } from '../../db/src/index.js'
import type { Context } from './context.js'
import { audit } from './audit.js'
import { boardSource, requireBoard } from './board-source.js'
import { rankIssue } from './board-ranks.js'
import { checkVersion, invalid, Problem } from './errors.js'
import { copyInput } from './issue-clone.js'
import { getIssue } from './issue-read.js'
import { createIssue, editIssue, lockProject, lockIssue, type EditIssue } from './issues.js'
import { requireIssue, issueVisible } from './permissions.js'
import { lockSprints } from './sprint-lock.js'
import { changeMembers } from './sprint-members.js'

function partition(card: IssueDetail, values: SplitInput['estimates']) {
  const source: EditIssue = {},
    created: EditIssue = {}
  for (const key of ['points', 'original_seconds', 'remaining_seconds'] as const) {
    const original = card[key],
      pair = values[key]
    if (original === null && !pair) continue
    if (!pair || original === null) invalid('estimates.' + key, 'PAIR_REQUIRED')
    // PostgreSQL numeric(12,2) values have an exact integer representation
    // in hundredths. Never compare floating-point sums like 0.1 + 0.2.
    const scaled = (value: number) => (key === 'points' ? Math.round(value * 100) : value)
    if (scaled(pair.source) + scaled(pair.created) !== scaled(original))
      invalid('estimates.' + key, 'SUM_MISMATCH')
    source[key] = pair.source
    created[key] = pair.created
  }
  return { source, created }
}

async function lockBoard(tx: Tx, ctx: Context, id: string, project: string, dest: SplitInput['destination']) {
  const { board_id, board_version } = dest
  if (dest.kind === 'SPRINT') {
    const locked = await lockSprints(tx, ctx, dest.sprint_id, undefined, [id])
    if (locked.board.id !== board_id) throw new Problem('CONFLICT')
    checkVersion(locked.sprint.version, dest.sprint_version)
  } else {
    const initial = await requireBoard(tx, ctx, board_id)
    for (const p of [...new Set([initial.home_project_id, project])].sort())
      await lockProject(tx, ctx, p, true)
    await tx
      .selectFrom('boards')
      .select('id')
      .where('id', '=', board_id)
      .forUpdate()
      .executeTakeFirstOrThrow()
  }
  const board = await requireBoard(tx, ctx, board_id)
  checkVersion(board.version, board_version)
  if (board.kind !== 'SCRUM' && (board.kind !== 'KANBAN' || !board.layout.backlog))
    invalid('destination', 'BACKLOG_REQUIRED')
  if (board.filter_id)
    await tx
      .selectFrom('filters')
      .select('id')
      .where('id', '=', board.filter_id)
      .forShare()
      .executeTakeFirstOrThrow()
  const source = await boardSource(tx, ctx, board, new Date().toISOString())
  const selected = async (issue: string, original: boolean) => {
    const match = await tx
      .selectFrom('issues as i')
      .innerJoin('board_column_statuses as m', 'm.status_id', 'i.status_id')
      .where('m.board_id', '=', board_id)
      .where('i.id', '=', issue)
      .where(issueVisible(ctx))
      .where(source.contains)
      .$if(original && board.kind === 'KANBAN', (q) =>
        q.where(sql<boolean>`exists(select from public.board_ranks r
     where r.tenant_id=i.tenant_id and r.board_id=${board_id}::uuid and r.issue_id=i.id and r.in_backlog)`),
      )
      .select('i.id')
      .executeTakeFirst()
    if (!match) throw new Problem('CONFLICT')
  }
  return { board, selected }
}

export async function splitIssue(
  tx: Tx,
  ctx: Context,
  id: string,
  input: SplitInput,
  version?: number,
): Promise<DerivedIssue> {
  const { destination, summary, estimates } = input
  const initial = await requireIssue(tx, ctx, id, 'issue.edit')
  const { board, selected } = await lockBoard(tx, ctx, id, initial.project_id, destination)
  const { row } = await lockIssue(tx, ctx, id, 'issue.edit', version, true)
  if (row.project_id !== initial.project_id) throw new Problem('CONFLICT')
  const card = await getIssue(tx, ctx, { id })
  if (card.type.level !== 0) invalid('issue_id', 'STANDARD_ISSUE_REQUIRED')
  const assigned = await tx
    .selectFrom('sprint_memberships')
    .select('id')
    .where('issue_id', '=', id)
    .where('left_at', 'is', null)
    .executeTakeFirst()
  if (assigned || (board.kind === 'SCRUM' && card.status.category === 'DONE')) throw new Problem('CONFLICT')
  await selected(id, true)
  const parts = partition(card, estimates)
  const data = await copyInput(tx, ctx, card, summary)
  const issue = await createIssue(tx, ctx, row.project_id, {
    ...data,
    ...parts.created,
    labels: card.labels,
    component_ids: card.components.filter((c) => c.active).map((c) => c.id),
  })
  if (Object.keys(parts.source).length) await editIssue(tx, ctx, id, parts.source, card.version)
  await selected(issue.id, false)
  if (destination.kind === 'SPRINT') {
    await changeMembers(
      tx,
      ctx,
      destination.sprint_id,
      { add_ids: [issue.id], remove_ids: [] },
      destination.sprint_version,
    )
  } else if (board.kind === 'KANBAN') {
    await rankIssue(tx, ctx, board.id, { issue_id: issue.id, in_backlog: true }, destination.board_version)
  }
  await audit(tx, ctx, { action: 'issue.split', target_type: 'issue', target_id: card.id })
  return { source_key: card.key, issue }
}
