import type { Tx } from '../../db/src/index.js'
import type { Context } from './context.js'
import type { FrozenForm } from '../../db/src/form-schema.js'
import type { FormSchema } from '../../contracts/src/forms.js'
import type { PortalCatalog } from '../../contracts/src/service.js'
import type { ServiceChannel } from '../../db/src/service-schema.js'
import { Problem } from './errors.js'
import { ensureCompatible } from './form-questions.js'
import { requirePortal } from './service-access.js'
import { hasFeature, requireFeature } from './features.js'
import { sql } from 'kysely'
import { firstBrandRoute } from './service-brand-match.js'
import { activePolicy, type AiRuntime } from './ai-settings.js'

export function exposedForm(schema: FrozenForm, revision_id: string): FormSchema {
  return { title: schema.title, revision_id, questions: schema.fields }
}
function offerings(tx: Tx, portal_id: string) {
  return tx
    .selectFrom('request_types as rt')
    .innerJoin('projects as p', 'p.id', 'rt.project_id')
    .innerJoin('forms as f', 'f.id', 'rt.form_id')
    .innerJoin('form_revisions as r', 'r.id', 'rt.form_revision_id')
    .innerJoin('memberships as m', 'm.user_id', 'f.service_id')
    .select([
      'rt.id',
      'rt.name',
      'rt.project_id',
      'rt.form_revision_id',
      'rt.form_id',
      'rt.status_map',
      'rt.type_id',
      'f.current_revision_id',
      'r.schema',
      'f.service_id',
      'm.id as membership_id',
    ])
    .where('p.archived_at', 'is', null)
    .where('p.kind', '=', 'SERVICE')
    .where('rt.portal_id', '=', portal_id)
    .where('rt.enabled', '=', true)
    .where('m.state', '=', 'DISABLED').where(sql<boolean>`rt.project_id=(select selected.project_id from (
      ${firstBrandRoute(sql`rt.tenant_id`, sql`rt.brand_id`, sql`rt.name`)}) selected)`)
}
type Offering = Awaited<ReturnType<ReturnType<typeof offerings>['executeTakeFirstOrThrow']>>
async function useForm(tx: Tx, ctx: Context, row: Offering) {
  if (
    row.schema.mode !== 'MEMBERS' ||
    row.current_revision_id !== row.form_revision_id ||
    row.schema.type_id !== row.type_id
  )
    throw new Problem('FORM_CHANGED')
  const actor: Context = { ...ctx, user_id: row.service_id, membership_id: row.membership_id, role: 'guest' }
  await ensureCompatible(tx, actor, row.project_id, row.schema, true)
  return actor
}
export async function activeOffering(
  tx: Tx,
  ctx: Context,
  slug: string,
  id: string,
  revision_id: string,
  channel: ServiceChannel,
) {
  return currentOffering(tx, ctx, slug, id, channel, revision_id)
}
export async function currentOffering(
  tx: Tx,
  ctx: Context,
  slug: string,
  id: string,
  channel: ServiceChannel,
  revision_id?: string,
) {
  const portal = await requirePortal(tx, ctx, slug)
  await requireFeature(tx, ctx, 'FORMS')
  if (!portal.channels.includes(channel)) throw new Problem('FORBIDDEN')
  const found = await offerings(tx, portal.id)
    .where('rt.id', '=', id)
    .forShare(['rt', 'f'])
    .executeTakeFirst()
  if (!found) throw new Problem('NOT_FOUND')
  if (revision_id !== undefined && found.form_revision_id !== revision_id) throw new Problem('FORM_CHANGED')
  const actor = await useForm(tx, ctx, found)
  return { portal, found, actor }
}
export async function customerCatalog(
  tx: Tx,
  ctx: Context,
  slug: string,
  runtime?: AiRuntime,
): Promise<PortalCatalog> {
  const { channels, id, name, brand_id, theme, locale } = await requirePortal(tx, ctx, slug)
  const portal = { id, slug, name, brand_id, theme, locale }
  const can_upload = await hasFeature(tx, ctx, 'FILES')
  const can_create = channels.includes('PORTAL') && (await hasFeature(tx, ctx, 'FORMS'))
  const services: PortalCatalog['services'] = []
  if (can_create) {
    const policy = runtime ? (await activePolicy(tx, ctx, runtime))?.policy : undefined
    const enabled = policy?.field_types.includes('KNOWLEDGE') && policy.monthly_dialogs > 0
    const rows = await offerings(tx, portal.id).orderBy('rt.name').orderBy('rt.id').execute()
    for (const row of rows) {
      try {
        await useForm(tx, ctx, row)
      } catch (e) {
        if (e instanceof Problem && ['FORM_CHANGED', 'CONFLICT', 'NOT_FOUND'].includes(e.code)) continue
        throw e
      }
      services.push({
        id: row.id,
        name: row.name,
        ...(enabled && policy?.project_ids.includes(row.project_id) && { can_ask: true }),
        summary_key: row.schema.questions.find((q) => q.target === 'summary')!.key,
        form: exposedForm(row.schema, row.form_revision_id),
      })
    }
  }
  return { portal, can_upload, can_create, services }
}
