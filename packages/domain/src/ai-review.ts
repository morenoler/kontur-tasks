import type { Tx } from '../../db/src/index.js'
import type { AiAction, AiReview } from '../../contracts/src/ai-model.js'
import type { Context } from './context.js'
import { fingerprint } from './ai-text.js'
import { proposedActions } from './ai-actions.js'
import { readOnlyActions } from './ai-readonly.js'
import type { AiContext } from './ai-context.js'
import { Problem } from './errors.js'

type SessionKey = { id: string; source_hash: string; purge_after: Date }
export function planDigest(row: SessionKey, plan: Omit<AiReview, 'digest'>) {
  return fingerprint({ session: row.id, input: row.source_hash, plan })
}

export async function draftReview(
  tx: Tx,
  ctx: Context,
  c: AiContext,
  row: SessionKey,
  content: string,
): Promise<AiReview> {
  const response: unknown = JSON.parse(content)
  const warnings = [...c.warnings]
  const diff: AiAction[] = c.commands.length
    ? await proposedActions(tx, ctx, c, response)
    : await readOnlyActions(tx, ctx, c, response, warnings)
  const primary = diff[0]!
  const text =
    primary.kind === 'DRAFT'
      ? primary.text
      : primary.kind === 'QUERY'
        ? primary.jql
        : primary.kind === 'INSERT'
          ? primary.text
          : (c.language === 'en' ? 'Proposed actions · ' : 'Предложено действий · ') + diff.length
  const journal: AiReview['journal'] = [
    { step: 'PLAN', items: [c.input.mode, ...c.commands, ...(c.commands.length ? [String(c.budget)] : [])] },
    { step: 'READ', items: c.evidence.map((e) => e.ref) },
    { step: 'PROPOSE', items: diff.map((d) => d.kind) },
  ]
  const expires_at = new Date(Math.min(Date.now() + 30 * 60_000, row.purge_after.getTime())).toISOString()
  const plan = { text, diff, warnings, journal, evidence_refs: c.evidence, expires_at }
  return { ...plan, digest: planDigest(row, plan) }
}

export async function readReview(
  tx: Tx,
  row: SessionKey & { review: Omit<AiReview, 'diff'> | null },
): Promise<AiReview> {
  if (!row.review) throw new Problem('CONFLICT')
  const proposals = await tx
    .selectFrom('ai_proposals')
    .select('action')
    .where('session_id', '=', row.id)
    .orderBy('position')
    .execute()
  const { digest, ...details } = row.review
  const diff = proposals.flatMap((p) => (p.action ? [p.action] : []))
  const plan = { ...details, diff }
  if (!diff.length || planDigest(row, plan) !== digest) throw new Problem('CONFLICT')
  return { ...plan, digest }
}
export async function clearProposals(tx: Tx, session: string) {
  await tx
    .updateTable('ai_proposals')
    .set({ action: null, updated_at: new Date() })
    .where('session_id', '=', session)
    .where('action', 'is not', null)
    .execute()
}
