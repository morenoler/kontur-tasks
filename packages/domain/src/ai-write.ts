import { finishedValues } from './ai-lifecycle.js'
import type { Tx } from '../../db/src/index.js'
import type { AiAction, AiApproval, AiResult } from '../../contracts/src/ai-model.js'
import type { Context } from './context.js'
import { lockAccess } from './access.js'
import { audit } from './audit.js'
import { createComment } from './comments.js'
import { Problem, checkVersion, invalid } from './errors.js'
import { lockProject, createIssue, editIssue } from './issues.js'
import { addIssueLink } from './links.js'
import { requireIssue } from './permissions.js'
import type { AiRuntime } from './ai-settings.js'
import { clearProposals, readReview } from './ai-review.js'
import { validateSimilar } from './ai-actions.js'
import { type AiRow, ownSession, receipt, refreshSources } from './ai-state.js'

async function replay(tx: Tx, row: AiRow, input: AiApproval) {
  const previous = await tx
    .selectFrom('ai_approvals')
    .where('session_id', '=', row.id)
    .select(['proposal_id', 'digest'])
    .execute()
  const selected = new Set(input.selected_action_ids)
  if (
    previous.length !== selected.size ||
    previous.some((p) => p.digest !== input.digest || !selected.has(p.proposal_id))
  )
    throw new Problem('CONFLICT')
  return receipt(row)
}

async function lockSources(tx: Tx, ctx: Context, row: AiRow) {
  await lockProject(tx, ctx, row.project_id, true)
  const original = await tx
    .selectFrom('ai_targets')
    .select(['issue_id', 'issue_version'])
    .where('session_id', '=', row.id)
    .orderBy('issue_id')
    .execute()
  if (!original.length) return
  const ids = original.map((r) => r.issue_id)
  // Recheck the entire batch under locks, even if the reviewer selected a
  // single action. Later actions may depend on the other issues' contents.
  const current = await tx
    .selectFrom('issues')
    .select(['id', 'version'])
    .where('id', 'in', ids)
    .orderBy('id')
    .forUpdate()
    .execute()
  if (current.length !== original.length) throw new Problem('NOT_FOUND')
  for (const item of current) {
    const grant = await requireIssue(tx, ctx, item.id)
    if (grant.project_id !== row.project_id) throw new Problem('STALE_VERSION')
    checkVersion(item.version, Number(original.find((r) => r.issue_id === item.id)!.issue_version))
  }
  const comments = row.review?.evidence_refs.flatMap((e) => (e.comment_id ? [e.comment_id] : [])) ?? []
  if (comments.length)
    await tx
      .selectFrom('comments')
      .select('id')
      .where('id', 'in', comments)
      .orderBy('id')
      .forShare()
      .execute()
}

async function executeAction(
  tx: Tx,
  ctx: Context,
  project: string,
  action: AiAction,
  created: Map<string, string>,
): Promise<AiResult> {
  const action_id = action.id
  switch (action.kind) {
    case 'CREATE': {
      const parent_id = action.parent_ref ? created.get(action.parent_ref) : undefined
      if (action.parent_ref && !parent_id) invalid('selected_action_ids', 'PARENT_REQUIRED')
      const issue = await createIssue(tx, ctx, project, {
        type_id: action.type_id,
        ...action.after,
        ...(parent_id && { parent_id }),
      })
      created.set(action.ref, issue.id)
      return { action_id, issue_id: issue.id, key: issue.key }
    }
    case 'UPDATE': {
      const current = await requireIssue(tx, ctx, action.issue.id, 'issue.edit')
      await editIssue(tx, ctx, current.id, action.after, Number(current.version))
      return { action_id, issue_id: current.id, key: action.issue.key }
    }
    case 'COMMENT':
      await createComment(tx, ctx, action.issue.id, { body: action.body, visibility: 'SHARED' })
      return { action_id, issue_id: action.issue.id, key: action.issue.key }
    case 'LINK': {
      const current = await requireIssue(tx, ctx, action.issue.id, 'issue.link')
      await addIssueLink(
        tx,
        ctx,
        current.id,
        { target_id: action.target.id, kind: action.relation },
        Number(current.version),
      )
      return { action_id, issue_id: current.id, key: action.issue.key }
    }
    case 'QUERY':
    case 'INSERT':
    case 'DRAFT':
      // The selected text is used only in a local editor or the W4 search form.
      return { action_id }
  }
}

export async function applySession(
  tx: Tx,
  ctx: Context,
  runtime: AiRuntime,
  id: string,
  input: AiApproval,
  version?: number,
) {
  await lockAccess(tx, ctx)
  const row = await ownSession(tx, ctx, id, true)
  if (row.state === 'APPLIED') return replay(tx, row, input)
  if (row.failure === 'ACCESS_CHANGED') {
    // Only disclose a revoked permission if all original issues remain visible.
    const targets = await tx
      .selectFrom('ai_targets')
      .select('issue_id')
      .where('session_id', '=', id)
      .execute()
    if (!targets.length) throw new Problem('NOT_FOUND')
    for (const target of targets) await requireIssue(tx, ctx, target.issue_id)
    throw new Problem('FORBIDDEN')
  }
  if (row.failure === 'STALE_SOURCE') throw new Problem('STALE_VERSION')
  if (row.state !== 'AWAITING_REVIEW') throw new Problem('CONFLICT')
  checkVersion(row.version, version)
  const review = await readReview(tx, row)
  if (review.digest !== input.digest) throw new Problem('CONFLICT')
  const selected = review.diff.filter((a) => input.selected_action_ids.includes(a.id))
  if (selected.length !== input.selected_action_ids.length) invalid('selected_action_ids')
  await lockSources(tx, ctx, row)
  await refreshSources(tx, ctx, runtime, row)
  await validateSimilar(tx, ctx, review.diff)
  const created = new Map<string, string>()
  for (const action of selected) {
    const result = await executeAction(tx, ctx, row.project_id, action, created)
    // The proposal UUID is the command key. A uniqueness violation rolls back
    // every command, including domain events, audit records and issue counters.
    await tx
      .insertInto('ai_approvals')
      .values({
        tenant_id: ctx.tenant_id,
        session_id: row.id,
        actor_id: ctx.user_id,
        proposal_id: action.id,
        digest: input.digest,
        result,
      })
      .execute()
  }
  const saved = await tx
    .updateTable('ai_sessions')
    .where('id', '=', id)
    .set({ ...finishedValues(), state: 'APPLIED' })
    .returning(['id', 'version', 'state'])
    .executeTakeFirstOrThrow()
  await clearProposals(tx, id)
  await audit(tx, ctx, {
    action: 'ai.applied',
    target_type: 'ai_session',
    target_id: id,
    changes: { mode: row.mode, actions: selected.map((a) => a.kind) },
  })
  return receipt(saved)
}
