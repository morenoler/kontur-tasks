import { randomUUID } from 'node:crypto'
import { digest, keyed } from './session.js'
import { sql } from 'kysely'
import type {} from '../../db/src/form-schema.js'
import type { Tx } from '../../db/src/index.js'
import type { FormDraft, FormInfo, FormPolicy, NewForm } from '../../contracts/src/forms.js'
import { audit } from './audit.js'
import { lockAccess } from './access.js'
import { requireManager, type Context } from './context.js'
import { checkVersion, Problem } from './errors.js'
import { emitEvent } from './events.js'
import { freezeForm } from './form-questions.js'
import { lockProject, resolveType } from './issues.js'
import { paging } from './members.js'
import { requireProject } from './permissions.js'

// The raw bearer token is never part of a stored command result, log or event.
export function formToken(secret: string, tenant: string, form: string, revision: string) {
  return keyed(secret, 'public-form-v1', [tenant, form, revision].join('/'))
}
async function record(
  tx: Tx,
  actor: Context,
  id: string,
  version: number,
  action: string,
  changes: Record<string, unknown> = {},
) {
  const kind = action === 'form.policy' ? 'form_policy' : 'form'
  await audit(tx, actor, { target_type: kind, target_id: id, action, changes })
  await emitEvent(tx, {
    tenant_id: actor.tenant_id,
    actor_id: actor.user_id,
    aggregate_type: kind,
    aggregate_id: id,
    aggregate_version: version,
    event_type: action,
    correlation_id: actor.trace_id,
  })
}
async function enabled(tx: Tx, tenant: string) {
  return tx
    .selectFrom('form_policy')
    .select(['id', 'enabled', 'version'])
    .where('tenant_id', '=', tenant)
    .executeTakeFirst()
}
export async function publicPolicy(tx: Tx, actor: Context): Promise<FormPolicy> {
  requireManager(actor)
  const row = await enabled(tx, actor.tenant_id)
  return { enabled: row?.enabled ?? false, version: Number(row?.version ?? 1) }
}
export async function setPublicPolicy(tx: Tx, actor: Context, allow: boolean, version?: number) {
  requireManager(actor)
  await lockAccess(tx, actor)
  const current = await publicPolicy(tx, actor)
  checkVersion(current.version, version)
  if (current.enabled === allow) return current
  const options = { enabled: allow, version: current.version + 1, updated_at: new Date() }
  const row = await tx
    .insertInto('form_policy')
    .values({ tenant_id: actor.tenant_id, ...options })
    .onConflict((c) => c.column('tenant_id').doUpdateSet(options))
    .returning('id')
    .executeTakeFirstOrThrow()
  if (!allow) {
    const routes = await tx
      .deleteFrom('form_routes')
      .where('tenant_id', '=', actor.tenant_id)
      .returning('form_id')
      .execute()
    for (const { form_id } of routes) {
      const changed = await tx
        .updateTable('forms')
        .set({ current_revision_id: null, version: sql<number>`version+1`, updated_at: new Date() })
        .where('id', '=', form_id)
        .returning('version')
        .executeTakeFirstOrThrow()
      await record(tx, actor, form_id, Number(changed.version), 'form.revoked', { organization: true })
    }
  }
  await record(tx, actor, row.id, options.version, 'form.policy', { enabled: allow })
  return { enabled: allow, version: options.version }
}
function rows(tx: Tx) {
  return tx
    .selectFrom('forms as f')
    .leftJoin('form_revisions as r', 'r.id', 'f.current_revision_id')
    .select([
      'f.id',
      'f.version',
      'f.title',
      'f.questions',
      'f.project_id',
      'f.type_id',
      'f.mode',
      'f.current_revision_id',
      'r.schema',
    ])
}
type Row = Awaited<ReturnType<ReturnType<typeof rows>['executeTakeFirstOrThrow']>>
function info({ schema, version, ...row }: Row): FormInfo {
  return {
    ...row,
    version: Number(version),
    published_mode: schema?.mode ?? null,
    has_changes: Number(version) !== schema?.source_version,
  }
}
async function details(tx: Tx, id: string) {
  return info(await rows(tx).where('f.id', '=', id).executeTakeFirstOrThrow())
}
export async function formList(
  tx: Tx,
  actor: Context,
  secret: string,
  project: string,
  query: { cursor?: string; limit?: number },
) {
  await requireProject(tx, actor, project, 'project.configure')
  const page = paging(actor, secret, 'forms/' + project, query)
  const cursor = page.position<string>()
  let q = rows(tx).where('f.project_id', '=', project)
  if (cursor) q = q.where('f.id', '>', cursor)
  const result = await q
    .orderBy('f.id')
    .limit(page.size + 1)
    .execute()
  return page.finish(result.map(info), (r) => r.id)
}
export async function requireFormAdmin(tx: Tx, ctx: Context, id: string) {
  const row = await tx.selectFrom('forms').select('project_id').where('id', '=', id).executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  await requireProject(tx, ctx, row.project_id, 'project.configure')
  return row.project_id
}
export async function createForm(tx: Tx, actor: Context, body: NewForm) {
  const { project_id, questions, ...values } = body
  await lockAccess(tx, actor)
  await lockProject(tx, actor, project_id)
  await requireProject(tx, actor, project_id, 'project.configure')
  await resolveType(tx, project_id, values.type_id)
  const service_id = randomUUID(),
    tenant_id = actor.tenant_id
  await tx
    .insertInto('users')
    .values({
      id: service_id,
      email: service_id + '@forms.invalid',
      name: 'Форма · ' + values.title,
      state: 'DISABLED',
      form_service: true,
      password_hash: '!',
      email_verified_at: null,
    })
    .execute()
  await tx
    .insertInto('memberships')
    .values({ tenant_id, user_id: service_id, role: 'guest', state: 'DISABLED' })
    .execute()
  const row = await tx
    .insertInto('forms')
    .values({
      ...values,
      tenant_id,
      project_id,
      service_id,
      questions: JSON.stringify(questions),
      current_revision_id: null,
    })
    .returning('id')
    .executeTakeFirstOrThrow()
  await record(tx, actor, row.id, 1, 'form.created', { project_id })
  return details(tx, row.id)
}
type Change = { action: 'edit'; body: FormDraft } | { action: 'publish' | 'revoke' }
export async function writeForm(
  tx: Tx,
  actor: Context,
  secret: string,
  id: string,
  change: Change,
  version?: number,
) {
  const project = await requireFormAdmin(tx, actor, id)
  await lockProject(tx, actor, project)
  await requireProject(tx, actor, project, 'project.configure')
  const current = await tx
    .selectFrom('forms')
    .selectAll()
    .where('id', '=', id)
    .forUpdate()
    .executeTakeFirstOrThrow()
  checkVersion(current.version, version)
  const next = { version: Number(current.version) + 1, updated_at: new Date() }
  if (change.action === 'edit') {
    const { questions, ...values } = change.body
    await resolveType(tx, project, values.type_id)
    await tx
      .updateTable('forms')
      .set({ ...next, ...values, questions: JSON.stringify(questions) })
      .where('id', '=', id)
      .execute()
    await record(tx, actor, id, next.version, 'form.edited')
  } else {
    const tenant_id = actor.tenant_id
    await tx.deleteFrom('form_routes').where('form_id', '=', id).execute()
    let revision: string | null = null
    if (change.action === 'publish') {
      if (current.mode === 'PUBLIC' && !(await enabled(tx, tenant_id))?.enabled)
        throw new Problem('FORBIDDEN')
      const schema = await freezeForm(tx, actor, project, current, next.version)
      revision = randomUUID()
      await tx
        .insertInto('form_revisions')
        .values({ id: revision, tenant_id, form_id: id, schema: JSON.stringify(schema) })
        .execute()
      if (schema.mode === 'PUBLIC') {
        const token_digest = digest(formToken(secret, tenant_id, id, revision))
        await tx
          .insertInto('form_routes')
          .values({ tenant_id, form_id: id, revision_id: revision, token_digest })
          .execute()
      }
    } else if (!current.current_revision_id) throw new Problem('CONFLICT')
    await tx
      .updateTable('forms')
      .set({ ...next, current_revision_id: revision })
      .where('id', '=', id)
      .execute()
    await record(tx, actor, id, next.version, revision ? 'form.published' : 'form.revoked', {
      revision_id: revision ?? current.current_revision_id,
    })
  }
  return details(tx, id)
}
export async function linkForForm(tx: Tx, actor: Context, secret: string, id: string) {
  await requireFormAdmin(tx, actor, id)
  const info = await details(tx, id)
  const revision_id = info.current_revision_id
  if (!revision_id) throw new Problem('NOT_FOUND')
  if (info.published_mode !== 'PUBLIC') return { revision_id, token: null }
  const token = formToken(secret, actor.tenant_id, id, revision_id)
  const binding = await tx
    .selectFrom('form_routes')
    .select('id')
    .where('form_id', '=', id)
    .where('token_digest', '=', digest(token))
    .executeTakeFirst()
  if (!binding) throw new Problem('CONFLICT')
  return { revision_id, token }
}
