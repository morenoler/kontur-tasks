import { randomBytes, randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { ChannelRow, MessageRow } from '../../db/src/service-channels-schema.js'
import type {
  ChannelInput,
  ChannelEdit,
  ServiceChannel,
  ChannelIssued,
  ChannelReceipt,
  MessageQuery,
  ChannelMessage,
  CustomerReview,
} from '../../contracts/src/service-channels.js'
import type { Context } from './context.js'
import type { IntegrationVault } from './integrations.js'
import { audit } from './audit.js'
import { emitEvent } from './events.js'
import { checkVersion, invalid, Problem } from './errors.js'
import { customerCatalog } from './service-catalog.js'
import { paging } from './members.js'
import { requirePortal, requirePortalRequest, requireServiceAdmin, agentRequest } from './service-access.js'
import { issueVisible } from './permissions.js'

export const channelKey = (id: string) => 'service-channel:' + id
function present(row: ChannelRow): ServiceChannel {
  const { id, version, project_id, portal_id, request_type_id, kind, name, enabled } = row
  return { id, version: Number(version), project_id, portal_id, request_type_id, kind, name, enabled }
}
export function receipt(row: MessageRow): ChannelReceipt {
  const { id, version, state, reason, request_id, conversation_id } = row
  return { id, version: Number(version), state, reason, request_id, conversation_id }
}
export async function administerChannel(tx: Tx, ctx: Context, id: string, lock = false) {
  const q = tx.selectFrom('service_channels').selectAll().where('id', '=', id)
  const row = await (lock ? q.forUpdate() : q).executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  await requireServiceAdmin(tx, ctx, row.project_id)
  return row
}
export async function administerMessage(tx: Tx, ctx: Context, id: string) {
  const ref = await tx
    .selectFrom('channel_messages')
    .select(['channel_id', 'request_id'])
    .where('id', '=', id)
    .executeTakeFirst()
  if (!ref) throw new Problem('NOT_FOUND')
  if (ref.request_id) await agentRequest(tx, ctx, ref.request_id)
  return administerChannel(tx, ctx, ref.channel_id)
}
async function target(tx: Tx, project_id: string, input: ChannelInput) {
  const row = await tx
    .selectFrom('request_types as rt')
    .innerJoin('portals as p', 'p.id', 'rt.portal_id')
    .innerJoin('service_brands as b', 'b.id', 'rt.brand_id')
    .where('rt.id', '=', input.request_type_id)
    .where('rt.portal_id', '=', input.portal_id)
    .where('rt.project_id', '=', project_id)
    .where('rt.enabled', '=', true)
    .where('p.enabled', '=', true)
    .select(['rt.brand_id', 'b.channels'])
    .executeTakeFirst()
  if (!row) invalid('request_type_id', 'UNAVAILABLE')
  if (!row.channels.includes(input.kind)) invalid('kind', 'CHANNEL_DISABLED')
  return row.brand_id
}

async function announce(tx: Tx, ctx: Context, row: ChannelRow, event: string) {
  const action = 'channel.' + event
  await audit(tx, ctx, {
    target_type: 'service_channel',
    target_id: row.id,
    action,
    changes: { version: Number(row.version), enabled: row.enabled, kind: row.kind },
  })
  await emitEvent(tx, {
    tenant_id: ctx.tenant_id,
    actor_id: ctx.user_id,
    aggregate_type: 'service_channel',
    aggregate_id: row.id,
    aggregate_version: row.version,
    event_type: action,
    correlation_id: ctx.trace_id,
  })
}

export async function createChannel(
  tx: Tx,
  ctx: Context,
  vault: IntegrationVault,
  project_id: string,
  input: ChannelInput,
): Promise<ChannelIssued> {
  await requireServiceAdmin(tx, ctx, project_id)
  const brand_id = await target(tx, project_id, input)
  const id = randomUUID(),
    signing_secret = randomBytes(32).toString('base64url')
  const sealed_key = vault.seal(ctx.tenant_id, channelKey(id), { signing_secret })
  const row = await tx
    .insertInto('service_channels')
    .values({
      ...input,
      id,
      tenant_id: ctx.tenant_id,
      project_id,
      brand_id,
      enabled: input.enabled ?? true,
      sealed_key,
    })
    .returningAll()
    .executeTakeFirstOrThrow()
  await announce(tx, ctx, row, 'created')
  return { ...present(row), signing_secret }
}
export async function editChannel(
  tx: Tx,
  ctx: Context,
  vault: IntegrationVault,
  id: string,
  patch: ChannelEdit | null,
  version?: number,
): Promise<ChannelIssued> {
  const prior = await administerChannel(tx, ctx, id, true)
  checkVersion(prior.version, version)
  if (patch && (patch.enabled || patch.request_type_id))
    await target(tx, prior.project_id, { ...prior, ...patch })
  const signing_secret = patch ? null : randomBytes(32).toString('base64url')
  const row = await tx
    .updateTable('service_channels')
    .where('id', '=', id)
    .set({
      ...patch,
      ...(signing_secret
        ? { sealed_key: vault.seal(ctx.tenant_id, channelKey(id), { signing_secret }) }
        : {}),
      version: sql<string>`version+1`,
      updated_at: new Date(),
    })
    .returningAll()
    .executeTakeFirstOrThrow()
  await announce(tx, ctx, row, signing_secret ? 'rotated' : 'updated')
  return signing_secret ? { ...present(row), signing_secret } : present(row)
}

type ListQuery = Pick<MessageQuery, 'cursor' | 'limit' | 'portal_id'>
export async function listChannels(tx: Tx, ctx: Context, secret: string, project: string, input: ListQuery) {
  await requireServiceAdmin(tx, ctx, project)
  const page = paging(ctx, secret, 'service/channels/' + project, input),
    after = page.position<string>()
  let q = tx.selectFrom('service_channels').where('project_id', '=', project).selectAll()
  if (input.portal_id) q = q.where('portal_id', '=', input.portal_id)
  if (after) q = q.where('id', '>', after)
  const rows = await q
    .orderBy('id')
    .limit(page.size + 1)
    .execute()
  return page.finish(rows.map(present), (row) => row.id)
}
export async function listMessages(
  tx: Tx,
  ctx: Context,
  secret: string,
  project: string,
  input: MessageQuery,
) {
  await requireServiceAdmin(tx, ctx, project)
  const page = paging(ctx, secret, 'service/messages/' + project, input),
    after = page.position<string>()
  let q = tx
    .selectFrom('channel_messages as m')
    .innerJoin('service_channels as c', 'c.id', 'm.channel_id')
    .where('c.project_id', '=', project)
    .selectAll('m')
    .select('c.kind')
    .where(sql<boolean>`(m.request_id is null or exists(select from public.service_requests sr
      join public.issues i on i.id=sr.issue_id where sr.id=m.request_id and ${issueVisible(ctx)}))`)
  if (input.portal_id) q = q.where('c.portal_id', '=', input.portal_id)
  if (input.channel_id) q = q.where('m.channel_id', '=', input.channel_id)
  if (input.state) q = q.where('m.state', '=', input.state)
  if (after) q = q.where('m.id', '>', after)
  const rows = await q
    .orderBy('m.id')
    .limit(page.size + 1)
    .execute()
  const data: ChannelMessage[] = rows.map((row) => ({
    ...receipt(row),
    channel_id: row.channel_id,
    kind: row.kind,
    sender_email: row.sender_email,
    external_event_id: row.external_event_id,
    attempts: row.attempts,
    subject: row.payload?.conversation_id ? null : (row.payload?.subject ?? null),
    created_at: row.created_at.toISOString(),
  }))
  return page.finish(data, (row) => row.id)
}

function customerInbox(tx: Tx, ctx: Context, portal: { id: string; brand_id: string }) {
  return tx
    .selectFrom('channel_messages as m')
    .innerJoin('service_channels as c', 'c.id', 'm.channel_id')
    .innerJoin('users as u', (join) => join.on('u.id', '=', ctx.user_id))
    .where('c.portal_id', '=', portal.id)
    .where('m.brand_id', '=', portal.brand_id)
    .where(sql<boolean>`(m.state='QUARANTINED' or m.confirmed_at is not null)`)
    .where(sql<boolean>`(m.sender_id is null or m.sender_id=u.id) and m.sender_email=lower(u.email)`)
    .selectAll('m')
    .select('c.kind')
}
export async function customerMessage(tx: Tx, ctx: Context, slug: string, id: string) {
  const row = await customerInbox(tx, ctx, await requirePortal(tx, ctx, slug))
    .where('m.id', '=', id)
    .executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  if (row.request_id) await requirePortalRequest(tx, ctx, slug, row.request_id)
  return row
}
export async function pendingMessages(tx: Tx, ctx: Context, secret: string, slug: string, input: ListQuery) {
  const page = paging(ctx, secret, 'portal/messages/' + slug, input),
    after = page.position<string>()
  let q = customerInbox(tx, ctx, await requirePortal(tx, ctx, slug))
    .where('m.state', '=', 'QUARANTINED')
    .select('c.request_type_id')
  if (after) q = q.where('m.id', '>', after)
  const rows = await q
    .orderBy('m.id')
    .limit(page.size + 1)
    .execute()
  // Resolve labels only from forms currently accessible to the reader. A
  // stale or unpublished form must not reveal hidden questions/options.
  const services = rows.some((row) => row.payload?.answers)
    ? (await customerCatalog(tx, ctx, slug)).services
    : []
  const data: CustomerReview[] = rows.map((row) => {
    const message = row.payload!
    const form = services.find((service) => service.id === row.request_type_id)?.form
    const questions =
      message.form_revision_id && message.form_revision_id !== form?.revision_id ? [] : form?.questions
    const answers = Object.entries(message.conversation_id ? {} : (message.answers ?? {})).map(
      ([key, raw]) => {
        const field = questions?.find((question) => question.key === key)
        const choices = field?.options ?? []
        const format = (value: unknown) =>
          choices.find((item) => item.id === value)?.name ?? String(value ?? '')
        const value = Array.isArray(raw) ? raw.map(format).join(', ') : format(raw)
        return { key, label: field?.label ?? key, value }
      },
    )
    return {
      answers,
      is_reply: Boolean(message.conversation_id),
      id: row.id,
      version: Number(row.version),
      kind: row.kind,
      subject: message.subject ?? '',
      body: message.body,
      created_at: row.created_at.toISOString(),
    }
  })
  return page.finish(data, (row) => row.id)
}
