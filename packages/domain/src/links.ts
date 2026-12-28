import { sql } from 'kysely'
import type { z } from 'zod'
import type { newIssueLink } from '../../contracts/src/issues.js'
import type { Tx } from '../../db/src/index.js'
import type { Context } from './context.js'
import { checkVersion, invalid, Problem } from './errors.js'
import { visibleLinks } from './issue-read.js'
import { lockProject, recordIssueChange } from './issues.js'
import { requireIssue } from './permissions.js'

export type LinkInput = z.infer<typeof newIssueLink>
type Edge = { source_id: string; target_id: string; kind: LinkInput['kind'] }

// The issue in the URL owns If-Match even when RELATES is stored in the other order.
// Lock all projects first, then both endpoints, in PostgreSQL UUID order.
async function lockPair(tx: Tx, ctx: Context, owner: string, peer: string, version?: number) {
  const ids = [owner, peer].sort()
  const projects = new Map<string, string>()
  for (const id of ids) projects.set(id, (await requireIssue(tx, ctx, id, 'issue.link')).project_id)
  for (const project of [...new Set(projects.values())].sort()) await lockProject(tx, ctx, project)
  await tx.selectFrom('issues').select('id').where('id', 'in', ids).orderBy('id').forUpdate().execute()
  for (const id of ids) {
    const grant = await requireIssue(tx, ctx, id, 'issue.link')
    if (projects.get(id) !== grant.project_id) throw new Problem('CONFLICT')
    if (id === owner) checkVersion(grant.version, version)
  }
}

async function record(tx: Tx, ctx: Context, edge: Edge, action: 'issue.linked' | 'issue.unlinked') {
  const { source_id, target_id, kind } = edge
  const changed = await tx
    .updateTable('issues')
    .where('id', 'in', [source_id, target_id])
    .set({ version: sql<string>`version+1`, updated_at: sql<Date>`clock_timestamp()` })
    .returning(['id', 'version'])
    .execute()
  for (const row of changed) {
    const source = row.id === source_id
    const linked_issue_id = source ? target_id : source_id
    const direction = kind === 'RELATES' ? 'BOTH' : source ? 'OUTGOING' : 'INCOMING'
    const change = { linked_issue_id, kind, direction }
    await recordIssueChange(
      tx,
      ctx,
      row,
      action,
      action === 'issue.unlinked' ? change : {},
      action === 'issue.linked' ? change : {},
      change,
    )
  }
}

export async function addIssueLink(tx: Tx, ctx: Context, id: string, input: LinkInput, version?: number) {
  const peer = input.target_id.toLowerCase()
  if (id === peer) invalid('target_id', 'SELF_LINK')
  await lockPair(tx, ctx, id, peer, version)
  const reverse = input.kind === 'RELATES' && id > peer
  const edge = { source_id: reverse ? peer : id, target_id: reverse ? id : peer, kind: input.kind }
  const inserted = await tx
    .insertInto('issue_links')
    .values({ tenant_id: ctx.tenant_id, ...edge })
    .onConflict((c) => c.constraint('issue_links_forward').doNothing())
    .returning('id')
    .executeTakeFirst()
  if (!inserted) throw new Problem('CONFLICT')
  await record(tx, ctx, edge, 'issue.linked')
  const [link] = await visibleLinks(tx, ctx, id, true, inserted.id)
  if (!link) throw new Problem('NOT_FOUND')
  return link
}

export async function removeIssueLink(tx: Tx, ctx: Context, id: string, linkId: string, version?: number) {
  await requireIssue(tx, ctx, id, 'issue.link')
  const edge = await tx
    .selectFrom('issue_links')
    .select(['source_id', 'target_id', 'kind'])
    .where('id', '=', linkId)
    .where((eb) => eb.or([eb('source_id', '=', id), eb('target_id', '=', id)]))
    .executeTakeFirst()
  if (!edge) throw new Problem('NOT_FOUND')
  await lockPair(tx, ctx, id, edge.source_id === id ? edge.target_id : edge.source_id, version)
  const removed = await tx.deleteFrom('issue_links').where('id', '=', linkId).executeTakeFirst()
  if (!removed.numDeletedRows) throw new Problem('NOT_FOUND')
  await record(tx, ctx, edge, 'issue.unlinked')
}
