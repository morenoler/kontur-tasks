import { createHash } from 'node:crypto'
import { sql, type Selectable } from 'kysely'
import type {} from '../../db/src/integrations-schema.js'
import type { DB, Tx } from '../../db/src/index.js'
import {
  notesInput,
  type NotesInput,
  type ReleaseNotes,
  type ReleaseTemplateInput,
  type ReleaseTemplate,
} from '../../contracts/src/development.js'
import { audit } from './audit.js'
import type { Context } from './context.js'
import { invalid, Problem } from './errors.js'
import { delegatedAccess, type IntegrationVault, type IntegrationQuery } from './integrations.js'
import { paging } from './members.js'
import { canonicalJson } from './pagination.js'
import { requireProject, issueVisible } from './permissions.js'
import { queueProviderAction } from './provider-deliveries.js'
import { readRelease } from './release-read.js'

function template(row: Selectable<DB['release_templates']>): ReleaseTemplate {
  return {
    id: row.id,
    version: Number(row.version),
    fields: row.fields as ReleaseTemplate['fields'],
    group_by: row.group_by,
    name: row.name,
  }
}
export async function createTemplate(tx: Tx, ctx: Context, project: string, input: ReleaseTemplateInput) {
  await requireProject(tx, ctx, project, 'release.manage')
  const added = await tx
    .insertInto('release_templates')
    .values({ tenant_id: ctx.tenant_id, project_id: project, ...input })
    .onConflict((c) => c.doNothing())
    .returningAll()
    .executeTakeFirst()
  if (!added) throw new Problem('CONFLICT')
  await audit(tx, ctx, {
    target_type: 'release_template',
    target_id: added.id,
    action: 'releaseTemplate.create',
    changes: { project_id: project },
  })
  return template(added)
}
export async function listTemplates(
  tx: Tx,
  ctx: Context,
  secret: string,
  project: string,
  query: IntegrationQuery,
) {
  await requireProject(tx, ctx, project)
  const page = paging(ctx, secret, 'release-templates:' + project, query),
    after = page.position<string>()
  const rows = await tx
    .selectFrom('release_templates')
    .selectAll()
    .where('project_id', '=', project)
    .$if(!!after, (q) => q.where('id', '>', after!))
    .orderBy('id')
    .limit(page.size + 1)
    .execute()
  return page.finish(rows.map(template), (row) => row.id)
}
export function html(value: string) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}
function markdown(value: string) {
  return value.replace(/[\r\n]+/g, ' ').replace(/[\\`*_{}[\]()<>#!|~&]/g, '\\$&')
}
type NoteRow = { key: string; summary: string; status: string; resolution: string; type: string }
function render(title: string, rows: NoteRow[], options: NotesInput) {
  const markup = options.format === 'HTML'
  const clean = markup ? html : markdown
  const groups = new Map<string, string[]>()
  for (const row of rows) {
    const key = options.group_by === 'TYPE' ? row.type : ''
    const entries = groups.get(key) ?? []
    entries.push(options.fields.map((field) => clean(row[field])).join(' · '))
    groups.set(key, entries)
  }
  const blocks = [markup ? '<h1>' + clean(title) + '</h1>' : '# ' + clean(title)]
  for (const [name, items] of groups) {
    if (name) blocks.push(markup ? '<h2>' + clean(name) + '</h2>' : '## ' + clean(name))
    blocks.push(
      markup
        ? '<ul>' + items.map((x) => '<li>' + x + '</li>').join('') + '</ul>'
        : items.map((x) => '- ' + x).join('\n'),
    )
  }
  return blocks.join(markup ? '\n' : '\n\n')
}
async function compose(tx: Tx, ctx: Context, releaseId: string, input: NotesInput) {
  const { row: release } = await readRelease(tx, ctx, releaseId, !!input.destination)
  if (release.deleted_at) throw new Problem('NOT_FOUND')
  const frozen =
    release.state === 'RELEASED'
      ? (
          await tx
            .selectFrom('release_snapshots')
            .select('items')
            .where('release_id', '=', releaseId)
            .executeTakeFirstOrThrow()
        ).items
      : null
  const snapshot = new Map(frozen?.map((x) => [x.id, x]))
  // The frozen composition survives renames and issue moves. Re-evaluate the
  // viewer's current issue permissions before selecting any snapshot values.
  const visible = await tx
    .selectFrom('issues as i')
    .innerJoin('issue_types as t', 't.id', 'i.type_id')
    .select([
      'i.id',
      'i.project_id',
      'i.key',
      'i.summary',
      'i.status_id',
      'i.resolution_id',
      ctx.locale === 'en' ? 't.name_en as type' : 't.name as type',
    ])
    .where(issueVisible(ctx, 'i', false))
    .where(
      frozen
        ? sql<boolean>`i.id=ANY(${[...snapshot.keys()]}::uuid[])`
        : sql<boolean>`EXISTS(SELECT 1 FROM public.issue_releases l
 WHERE l.tenant_id=i.tenant_id AND l.issue_id=i.id AND l.release_id=${releaseId}::uuid AND l.kind='FIX')`,
    )
    .orderBy('t.position')
    .orderBy('i.id')
    .execute()
  const dictionary = ctx.locale === 'en' ? 'name_en as label' : 'name as label'
  const states = await tx.selectFrom('statuses').select(['id', dictionary]).execute()
  const resolutions = await tx.selectFrom('resolutions').select(['id', dictionary]).execute()
  const labels = new Map(states.map((r) => [r.id, r.label]))
  const resolutionLabels = new Map(resolutions.map((r) => [r.id, r.label]))
  const lines = visible.map((row) => {
    const item = snapshot.get(row.id) ?? row
    return {
      type: row.type,
      key: item.key,
      summary: item.summary,
      status: labels.get(item.status_id) ?? '—',
      resolution: item.resolution_id ? (resolutionLabels.get(item.resolution_id) ?? '—') : '—',
    }
  })
  const title = (ctx.locale === 'en' ? 'Release ' : 'Версия ') + release.name
  const content = render(title, lines, input)
  if (Buffer.byteLength(content) > 1024 * 1024) throw new Problem('PAYLOAD_TOO_LARGE')
  const file: ReleaseNotes = {
    content,
    format: input.format,
    filename: 'release-' + release.id + '.' + (input.format === 'HTML' ? 'html' : 'md'),
    preview_id: null,
    draft_url: null,
    delivery_id: null,
    delivery_state: null,
  }
  const { fields, group_by, format, destination } = input
  const request = { fields, group_by, format, destination }
  const digest = createHash('sha256').update(canonicalJson({ releaseId, content, request })).digest('hex')
  const project_ids = [...new Set([release.project_id, ...visible.map((row) => row.project_id)])]
  return { file, title, digest, request, project_ids, project_id: release.project_id }
}

export async function prepareNotes(
  tx: Tx,
  ctx: Context,
  vault: IntegrationVault,
  releaseId: string,
  input: NotesInput,
): Promise<ReleaseNotes> {
  const { destination, confirmed_preview_id } = input
  if (confirmed_preview_id && !destination) invalid('destination', 'REQUIRED')
  const { file, digest, request, project_ids, project_id } = await compose(tx, ctx, releaseId, input)
  if (!destination) return file
  const { connection_id, space } = destination
  await delegatedAccess(tx, ctx, vault, connection_id, 'CONFLUENCE', project_ids)
  if (!confirmed_preview_id) {
    const row = await tx
      .insertInto('release_note_previews')
      .values({
        tenant_id: ctx.tenant_id,
        release_id: releaseId,
        user_id: ctx.user_id,
        connection_id,
        destination: space,
        digest,
        request,
        expires_at: sql<Date>`clock_timestamp()+interval '15 minutes'`,
      })
      .returning('id')
      .executeTakeFirstOrThrow()
    return { ...file, preview_id: row.id }
  }
  // Immutable previews have no UPDATE grant. Serialize confirmations by
  // tenant and preview, including distinct idempotency keys.
  await sql`SELECT pg_advisory_xact_lock(hashtextextended('draft:'||${ctx.tenant_id}::text||${confirmed_preview_id}::text,0))`.execute(
    tx,
  )
  const preview = await tx
    .selectFrom('release_note_previews')
    .selectAll()
    .where('id', '=', confirmed_preview_id)
    .where('release_id', '=', releaseId)
    .where('user_id', '=', ctx.user_id)
    .executeTakeFirst()
  if (!preview) throw new Problem('NOT_FOUND')
  if (preview.digest !== digest || preview.connection_id !== connection_id || preview.destination !== space)
    throw new Problem('CONFLICT')
  const pending = await readDispatch(tx, preview.id)
  if (pending) return { ...file, preview_id: preview.id, ...pending }
  if (preview.expires_at.getTime() <= Date.now()) throw new Problem('LINK_EXPIRED')
  const delivery_id = await queueProviderAction(tx, ctx, {
    operation: 'DRAFT',
    project_id,
    connection_id,
    destination: space,
    preview_id: preview.id,
    issue_id: null,
  })
  return { ...file, preview_id: preview.id, delivery_id, delivery_state: 'PENDING' }
}
async function readDispatch(tx: Tx, id: string) {
  const row = await tx
    .selectFrom('provider_deliveries as p')
    .innerJoin('deliveries as d', 'd.id', 'p.delivery_id')
    .select(['p.delivery_id', 'p.result_url', 'd.state'])
    .where('p.preview_id', '=', id)
    .executeTakeFirst()
  return row
    ? {
        delivery_id: row.delivery_id,
        delivery_state: row.state,
        draft_url: row.state === 'SUCCEEDED' ? row.result_url : null,
      }
    : undefined
}

export async function loadDraft(
  tx: Tx,
  ctx: Context,
  vault: IntegrationVault,
  previewId: string,
  releaseId?: string,
) {
  const row = await tx
    .selectFrom('release_note_previews')
    .selectAll()
    .where('id', '=', previewId)
    .where('user_id', '=', ctx.user_id)
    .executeTakeFirst()
  if (!row || (releaseId && row.release_id !== releaseId)) throw new Problem('NOT_FOUND')
  const request = notesInput.parse(row.request)
  const data = await compose(tx, ctx, row.release_id, request)
  if (row.digest !== data.digest) throw new Problem('CONFLICT')
  const auth = await delegatedAccess(tx, ctx, vault, row.connection_id, 'CONFLUENCE', data.project_ids)
  return { auth, title: data.title, file: data.file, space: row.destination }
}
export async function readPreview(
  tx: Tx,
  ctx: Context,
  vault: IntegrationVault,
  releaseId: string,
  previewId: string,
): Promise<ReleaseNotes> {
  const { file } = await loadDraft(tx, ctx, vault, previewId, releaseId)
  return { ...file, preview_id: previewId, ...(await readDispatch(tx, previewId)) }
}
