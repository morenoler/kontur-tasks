import type { CloneInput, DerivedIssue } from '../../contracts/src/issues.js'
import type { IssueDetail } from '../../contracts/src/types.js'
import type { FieldValue } from '../../contracts/src/fields.js'
import type { Tx } from '../../db/src/index.js'
import type { Context } from './context.js'
import { Problem } from './errors.js'
import { audit } from './audit.js'
import { attachmentEvent } from './attachment-events.js'
import { normalizedValue } from './field-values.js'
import { screenFields } from './issue-fields.js'
import { createIssue, lockIssue, lockProject, type CreateIssue } from './issues.js'
import { childSequence, getIssue } from './issue-read.js'
import { addIssueLink } from './links.js'
import { issueVisible, requireIssue } from './permissions.js'

// Only values the actor can read on the source and enter on the current
// creation screen are transferable. Retired options are not new selections.
export async function copyInput(
  tx: Tx,
  ctx: Context,
  source: IssueDetail,
  summary: string,
  parent_id = source.parent_id,
): Promise<CreateIssue> {
  const { project_id, type_id, priority_id, description, security_level_id } = source
  const project = await lockProject(tx, ctx, project_id, true)
  const screen = await screenFields(tx, ctx, { project_id, type_id }, 'CREATE')
  const custom_fields: Record<string, FieldValue> = {}
  for (const field of source.custom_fields) {
    const target = screen.find((f) => f.id === field.id && f.writable)
    if (!target || field.value === null) continue
    const value = normalizedValue(target.kind, field.value, target.options)
    if (value !== undefined) custom_fields[target.id] = value
  }
  // A subtask inherits the copied parent's level. A nondefault level
  // remains explicit and goes through the ordinary security check.
  const setLevel = source.type.level !== -1 && project.default_security_level_id !== security_level_id
  return {
    type_id,
    summary,
    description,
    priority_id,
    parent_id,
    custom_fields,
    ...(setLevel && { security_level_id }),
  }
}

async function copyAttachments(tx: Tx, ctx: Context, source: string, issue_id: string) {
  await requireIssue(tx, ctx, source)
  await requireIssue(tx, ctx, issue_id, 'file.add')
  // A comment owns its files and their visibility. Never turn an internal
  // note's attachment into a public card attachment. Pending files stay put.
  const files = await tx
    .selectFrom('attachments')
    .select(['kind', 'filename', 'url', 'object_key', 'size_bytes', 'media_type'])
    .where('issue_id', '=', source)
    .where('deleted_at', 'is', null)
    .where('comment_id', 'is', null)
    .where('state', '=', 'READY')
    .orderBy('id')
    .forShare()
    .execute()
  for (const file of files) {
    const row = await tx
      .insertInto('attachments')
      .values({ ...file, tenant_id: ctx.tenant_id, issue_id, uploader_id: ctx.user_id, state: 'READY' })
      .returningAll()
      .executeTakeFirstOrThrow()
    await attachmentEvent(tx, ctx, row, 'attachment.ready')
  }
}

async function sources(tx: Tx, ctx: Context, id: string, children: boolean) {
  const root = await getIssue(tx, ctx, { id })
  const items = [root]
  if (children && root.type.level === 0) {
    const rows = await tx
      .selectFrom('issues as i')
      .innerJoin('issue_types as t', 't.id', 'i.type_id')
      .select('i.id')
      .where('i.parent_id', '=', id)
      .where('t.level', '=', -1)
      .where(issueVisible(ctx))
      .orderBy('i.created_at')
      .orderBy(childSequence('i'))
      .execute()
    for (const child of rows) items.push(await getIssue(tx, ctx, { id: child.id }))
  }
  return items
}
async function projectsForLinks(tx: Tx, ctx: Context, items: IssueDetail[]) {
  const peers = items.flatMap((i) => i.links.map((l) => l.issue.id))
  if (!peers.length) return []
  const rows = await tx
    .selectFrom('issues as i')
    .select('i.project_id')
    .distinct()
    .where('i.id', 'in', peers)
    .where(issueVisible(ctx))
    .execute()
  return rows.map((row) => row.project_id)
}

async function copyLinks(tx: Tx, ctx: Context, items: IssueDetail[], copies: Map<string, IssueDetail>) {
  const done = new Set<string>()
  for (const item of items) {
    for (const link of item.links) {
      if (done.has(link.id)) continue
      done.add(link.id)
      if (!link.can_remove) throw new Problem('FORBIDDEN')
      const clone = copies.get(item.id)!
      const peer = copies.get(link.issue.id)?.id ?? link.issue.id
      const [from, to] = link.direction === 'INCOMING' ? [peer, clone.id] : [clone.id, peer]
      const owner = await requireIssue(tx, ctx, from, 'issue.link')
      await addIssueLink(tx, ctx, from, { target_id: to, kind: link.kind }, Number(owner.version))
    }
  }
}

export async function cloneIssue(
  tx: Tx,
  ctx: Context,
  id: string,
  input: CloneInput,
  version?: number,
): Promise<DerivedIssue> {
  const initial = await requireIssue(tx, ctx, id, 'issue.create')
  const children = input.include.includes('SUBTASKS'),
    links = input.include.includes('LINKS')
  const projects = new Set([initial.project_id])
  // Establish the same global project lock order as a manual link change.
  if (links)
    for (const p of await projectsForLinks(tx, ctx, await sources(tx, ctx, id, children))) projects.add(p)
  for (const p of [...projects].sort()) await lockProject(tx, ctx, p, p === initial.project_id)
  const { row } = await lockIssue(tx, ctx, id, 'issue.create', version, true)
  if (row.project_id !== initial.project_id) throw new Problem('CONFLICT')
  const items = await sources(tx, ctx, id, children)
  if (links && (await projectsForLinks(tx, ctx, items)).some((p) => !projects.has(p)))
    throw new Problem('CONFLICT')
  const copies = new Map<string, IssueDetail>()
  for (const source of items) {
    const data = await copyInput(
      tx,
      ctx,
      source,
      source.id === id ? input.summary : source.summary,
      source.id === id ? source.parent_id : copies.get(id)!.id,
    )
    const created = await createIssue(tx, ctx, row.project_id, data)
    copies.set(source.id, created)
    if (input.include.includes('ATTACHMENTS')) await copyAttachments(tx, ctx, source.id, created.id)
  }
  if (links) await copyLinks(tx, ctx, items, copies)
  const clone = copies.get(id)!
  await audit(tx, ctx, { action: 'issue.cloned', target_type: 'issue', target_id: clone.id })
  return { source_key: row.key, issue: await getIssue(tx, ctx, { id: clone.id }) }
}
