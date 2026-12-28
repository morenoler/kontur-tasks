import type { Tx } from '../../db/src/index.js'
import type { Context } from './context.js'
import type { RequestRow } from '../../db/src/service-schema.js'
import type { ExtraForm, PortalAnswer } from '../../contracts/src/service.js'
import { sql } from 'kysely'
import { requireFeature } from './features.js'
import { agentRequest, requirePortalRequest, touchRequest } from './service-access.js'
import { getPortalRequest, getAgentRequest } from './service-read.js'
import { recordRequestEvent } from './service-replies.js'
import { ensureCompatible, mapAnswers } from './form-questions.js'
import { Problem, checkVersion } from './errors.js'
import { requireIssue } from './permissions.js'

async function formFor(tx: Tx, ctx: Context, request: RequestRow, revision: string, shared: boolean) {
  await requireFeature(tx, ctx, 'FORMS')
  const form = await tx
    .selectFrom('form_revisions as r')
    .innerJoin('forms as f', 'f.id', 'r.form_id')
    .innerJoin('issues as i', 'i.project_id', 'f.project_id')
    .select(['r.schema', 'f.current_revision_id', 'i.type_id'])
    .where('r.id', '=', revision)
    .where('i.id', '=', request.issue_id)
    .where('f.project_id', '=', request.project_id)
    .forShare('f')
    .executeTakeFirst()
  if (!form || form.schema.type_id !== form.type_id || (shared && form.schema.mode !== 'MEMBERS'))
    throw new Problem('NOT_FOUND')
  if (form.current_revision_id !== revision) throw new Problem('FORM_CHANGED')
  await ensureCompatible(tx, ctx, request.project_id, form.schema, true)
  return form.schema
}
async function lock(tx: Tx, ctx: Context, id: string) {
  await tx
    .selectFrom('tenants')
    .select('id')
    .where('id', '=', ctx.tenant_id)
    .forShare()
    .executeTakeFirstOrThrow()
  const r = await tx
    .selectFrom('service_requests')
    .selectAll()
    .where('id', '=', id)
    .forUpdate()
    .executeTakeFirst()
  if (!r) throw new Problem('NOT_FOUND')
  return r
}
async function changed(tx: Tx, ctx: Context, id: string, shared: boolean, kind: string) {
  if (shared) await touchRequest(tx, id)
  else
    await tx
      .updateTable('service_requests')
      .set({ assignment_revision: sql<string>`assignment_revision+1` })
      .where('id', '=', id)
      .execute()
  await recordRequestEvent(tx, ctx, id, kind)
}
export async function attachExtraForm(tx: Tx, ctx: Context, id: string, input: ExtraForm, version: number) {
  const r = await lock(tx, ctx, id)
  await agentRequest(tx, ctx, id)
  const shared = input.visibility === 'SHARED'
  await requireIssue(tx, ctx, r.issue_id, shared ? 'comment.shared' : 'comment.internal')
  checkVersion(Number(r.version) + Number(r.assignment_revision), version)
  await formFor(tx, ctx, r, input.form_revision_id, shared)
  await tx
    .insertInto('request_forms')
    .values({
      ...input,
      tenant_id: ctx.tenant_id,
      request_id: id,
      author_id: ctx.user_id,
      answers: null,
      answered_by: null,
    })
    .execute()
  await changed(tx, ctx, id, shared, 'request.form_attached')
  return getAgentRequest(tx, ctx, id)
}
export async function submitExtraForm(
  tx: Tx,
  ctx: Context,
  id: string,
  form_id: string,
  input: PortalAnswer,
  version: number,
  slug?: string,
) {
  const r = await lock(tx, ctx, id)
  if (slug) {
    await requirePortalRequest(tx, ctx, slug, id)
    if (ctx.user_id !== r.requester_id) throw new Problem('FORBIDDEN')
  } else {
    await agentRequest(tx, ctx, id)
    await requireIssue(tx, ctx, r.issue_id, 'comment.internal')
  }
  const current = await tx
    .selectFrom('request_forms')
    .selectAll()
    .where('request_id', '=', id)
    .where('id', '=', form_id)
    .where('visibility', '=', slug ? 'SHARED' : 'INTERNAL')
    .forUpdate()
    .executeTakeFirst()
  if (!current) throw new Problem('NOT_FOUND')
  checkVersion(current.version, version)
  if (current.answered_by) throw new Problem('CONFLICT')
  const schema = await formFor(tx, ctx, r, current.form_revision_id, !!slug)
  mapAnswers(schema, { revision_id: current.form_revision_id, answers: input.answers })
  await tx
    .updateTable('request_forms')
    .set({
      answers: input.answers,
      answered_by: ctx.user_id,
      updated_at: sql<Date>`clock_timestamp()`,
      version: sql<string>`version+1`,
    })
    .where('id', '=', form_id)
    .execute()
  await changed(tx, ctx, id, !!slug, 'request.form_answered')
  return slug ? getPortalRequest(tx, ctx, slug, id) : getAgentRequest(tx, ctx, id)
}
