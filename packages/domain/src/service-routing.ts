import { createHash } from 'node:crypto'
import { sql } from 'kysely'
import type {} from '../../db/src/form-schema.js'
import type { Tx } from '../../db/src/index.js'
import type { ChannelRow, MessageRow } from '../../db/src/service-channels-schema.js'
import {
  channelEnvelope,
  type ChannelReceipt,
  type ChannelEnvelope,
  type ChannelAck,
} from '../../contracts/src/service-channels.js'
import type { FormInput } from '../../contracts/src/forms.js'
import { questionVisible } from '../../contracts/src/forms.js'
import { activeContext, type Context } from './context.js'
import { checkVersion, invalid, Problem } from './errors.js'
import { emitEvent } from './events.js'
import { audit } from './audit.js'
import { requireFeature } from './features.js'
import { administerMessage, channelKey, customerMessage, receipt } from './service-channels.js'
import { requirePortal, requirePortalRequest } from './service-access.js'
import { canonicalJson } from './pagination.js'
import type { IntegrationVault } from './integrations.js'

type PortalInput = {
  request_type_id: string
  form_revision_id: string
  answers: FormInput['answers']
  attachment_ids: string[]
}
export type ChannelActions = {
  create: (
    tx: Tx,
    ctx: Context,
    slug: string,
    input: PortalInput,
    channel: ChannelRow['kind'],
  ) => Promise<{ id: string }>
  reply: (
    tx: Tx,
    ctx: Context,
    slug: string,
    id: string,
    input: { body: string; attachment_ids: string[] },
    channel: ChannelRow['kind'],
  ) => Promise<unknown>
}
type Outcome = Pick<ChannelReceipt, 'state' | 'reason' | 'request_id' | 'conversation_id'>
function rejected(reason: NonNullable<Outcome['reason']>): Outcome {
  const state = ['UNKNOWN_SENDER', 'UNVERIFIED_SENDER'].includes(reason) ? 'QUARANTINED' : 'FAILED'
  return { state, reason, request_id: null, conversation_id: null }
}

async function sender(tx: Tx, row: MessageRow) {
  const match = await tx
    .selectFrom('customer_profiles as c')
    .innerJoin('users as u', 'u.id', 'c.user_id')
    .innerJoin('memberships as m', 'm.user_id', 'u.id')
    .where('c.brand_id', '=', row.brand_id)
    .where('c.active', '=', true)
    .where('m.role', '!=', 'guest')
    .where('m.state', '=', 'ACTIVE')
    .where('u.state', '=', 'ACTIVE')
    .where('u.email_verified_at', 'is not', null)
    .where(sql<boolean>`lower(u.email)=${row.sender_email}`)
    .select('u.id')
    .executeTakeFirst()
  if (!match || (row.sender_id && row.sender_id !== match.id)) return null
  return match.id
}

function channelAnswers(
  data: ChannelEnvelope,
  questions: import('../../contracts/src/forms.js').FormQuestion[],
) {
  if (data.answers) return data.answers
  const answers: FormInput['answers'] = {}
  for (const field of questions) {
    if (!questionVisible(field, answers)) continue
    if (field.target === 'summary') answers[field.key] = data.subject || [...data.body].slice(0, 255).join('')
    if (field.target === 'description') answers[field.key] = data.body
  }
  return answers
}

async function route(
  tx: Tx,
  ctx: Context,
  service: ChannelRow,
  data: ChannelEnvelope,
  actions: ChannelActions,
): Promise<Outcome> {
  const target = await tx
    .selectFrom('request_types as rt')
    .innerJoin('portals as p', 'p.id', 'rt.portal_id')
    .innerJoin('form_revisions as f', 'f.id', 'rt.form_revision_id')
    .innerJoin('service_brands as b', 'b.id', 'rt.brand_id')
    .where('rt.id', '=', service.request_type_id)
    .where('p.id', '=', service.portal_id)
    .where('rt.brand_id', '=', service.brand_id)
    .select(['rt.enabled', 'rt.form_revision_id', 'f.schema', 'p.slug', 'p.enabled as live', 'b.channels'])
    .executeTakeFirst()
  if (!service.enabled || !target?.live || !target.channels.includes(service.kind))
    return rejected('CHANNEL_DISABLED')
  await requirePortal(tx, ctx, target.slug)
  if (data.conversation_id) {
    const thread = await tx
      .selectFrom('channel_threads')
      .select(['id', 'request_id'])
      .where('id', '=', data.conversation_id)
      .where('channel_id', '=', service.id)
      .where('brand_id', '=', service.brand_id)
      .executeTakeFirst()
    if (!thread) return rejected('THREAD_NOT_FOUND')
    await requirePortalRequest(tx, ctx, target.slug, thread.request_id)
    await actions.reply(
      tx,
      ctx,
      target.slug,
      thread.request_id,
      { body: data.body, attachment_ids: [] },
      service.kind,
    )
    return { state: 'PROCESSED', reason: null, request_id: thread.request_id, conversation_id: thread.id }
  }
  if (service.kind === 'EMAIL' && /^\s*(?:re|ответ|aw|sv)\s*:/iu.test(data.subject ?? ''))
    return rejected('THREAD_REQUIRED')
  if (!target.enabled) return rejected('ROUTING_FAILED')
  if (data.form_revision_id && data.form_revision_id !== target.form_revision_id)
    return rejected('FORM_CHANGED')
  const input = {
    request_type_id: service.request_type_id,
    form_revision_id: target.form_revision_id,
    answers: channelAnswers(data, target.schema.questions),
    attachment_ids: [],
  }
  const request = await actions.create(tx, ctx, target.slug, input, service.kind)
  const thread = await tx
    .insertInto('channel_threads')
    .values({
      tenant_id: ctx.tenant_id,
      brand_id: service.brand_id,
      channel_id: service.id,
      request_id: request.id,
    })
    .returning('id')
    .executeTakeFirstOrThrow()
  return { state: 'PROCESSED', reason: null, request_id: request.id, conversation_id: thread.id }
}

async function tryRoute(
  tx: Tx,
  service: ChannelRow,
  user_id: string,
  data: ChannelEnvelope,
  trace_id: string,
  actions: ChannelActions,
): Promise<Outcome> {
  // Keep the inbox record when form validation or routing fails, but never
  // commit a partial issue, comment, or request event from the failed attempt.
  await sql`savepoint service_route`.execute(tx)
  try {
    const actor = await activeContext(tx, { tenant_id: service.tenant_id, user_id, trace_id })
    const result = await route(tx, actor, service, data, actions)
    await sql`release savepoint service_route`.execute(tx)
    return result
  } catch (error) {
    await sql`rollback to savepoint service_route`.execute(tx)
    await sql`release savepoint service_route`.execute(tx)
    if (error instanceof Problem) {
      if (error.code === 'FORM_CHANGED') return rejected('FORM_CHANGED')
      if (error.code === 'VALIDATION_ERROR') return rejected('INVALID_FORM')
      if (data.conversation_id && (error.code === 'NOT_FOUND' || error.code === 'FORBIDDEN'))
        return rejected('THREAD_NOT_FOUND')
    }
    return rejected('ROUTING_FAILED')
  }
}

async function attempt(
  tx: Tx,
  service: ChannelRow,
  row: MessageRow,
  trace_id: string,
  actions: ChannelActions,
  confirm?: Context,
) {
  const payload = row.payload
  if (!payload || row.state === 'PROCESSED') throw new Problem('CONFLICT')
  const user_id = await sender(tx, row)
  if (confirm && confirm.user_id !== user_id) throw new Problem('NOT_FOUND')
  const confirmed_at = confirm ? new Date() : row.confirmed_at
  const outcome = !user_id
    ? rejected('UNKNOWN_SENDER')
    : !payload.sender_verified && !confirmed_at
      ? rejected('UNVERIFIED_SENDER')
      : await tryRoute(tx, service, user_id, payload, trace_id, actions)
  const result = await tx
    .updateTable('channel_messages')
    .where('id', '=', row.id)
    .set({
      ...outcome,
      payload: outcome.state === 'PROCESSED' ? null : payload,
      sender_id: user_id ?? row.sender_id,
      confirmed_at,
      attempts: row.attempts + 1,
      version: sql<string>`version+1`,
      updated_at: new Date(),
    })
    .returningAll()
    .executeTakeFirstOrThrow()
  await emitEvent(tx, {
    tenant_id: service.tenant_id,
    actor_id: confirm?.user_id ?? null,
    aggregate_type: 'channel_message',
    aggregate_id: row.id,
    aggregate_version: result.version,
    event_type: 'channel_message.' + outcome.state.toLowerCase(),
    correlation_id: trace_id,
  })
  return receipt(result)
}

export async function receiveChannel(
  tx: Tx,
  tenant_id: string,
  id: string,
  trace_id: string,
  vault: IntegrationVault,
  raw: Buffer,
  authenticate: (secret: string) => void,
  actions: ChannelActions,
): Promise<ChannelAck> {
  await requireFeature(tx, { tenant_id }, 'SERVICE')
  const row = await tx
    .selectFrom('service_channels')
    .selectAll()
    .where('id', '=', id)
    .forShare()
    .executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  authenticate(vault.open(tenant_id, channelKey(id), row.sealed_key).signing_secret)
  if (!row.enabled) throw new Problem('FORBIDDEN')
  let parsed: unknown
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw))
  } catch {
    throw new Problem('BAD_REQUEST')
  }
  const valid = channelEnvelope.safeParse(parsed)
  if (!valid.success) invalid('message')
  const payload = valid.data
  const fingerprint = createHash('sha256').update(canonicalJson(payload)).digest('hex')
  const created = await tx
    .insertInto('channel_messages')
    .values({
      tenant_id,
      brand_id: row.brand_id,
      channel_id: id,
      external_event_id: payload.external_event_id,
      fingerprint,
      sender_email: payload.sender_email.toLowerCase(),
      sender_id: null,
      confirmed_at: null,
      state: 'FAILED',
      reason: 'ROUTING_FAILED',
      payload,
      request_id: null,
      conversation_id: null,
    })
    .onConflict((c) => c.columns(['tenant_id', 'channel_id', 'external_event_id']).doNothing())
    .returningAll()
    .executeTakeFirst()
  if (!created) {
    const prior = await tx
      .selectFrom('channel_messages')
      .selectAll()
      .where('channel_id', '=', id)
      .where('external_event_id', '=', payload.external_event_id)
      .executeTakeFirstOrThrow()
    if (prior.fingerprint !== fingerprint) throw new Problem('KEY_REUSED')
    return { ...receipt(prior), duplicate: true }
  }
  return { ...(await attempt(tx, row, created, trace_id, actions)), duplicate: false }
}

export async function retryMessage(
  tx: Tx,
  ctx: Context,
  id: string,
  actions: ChannelActions,
  version?: number,
  slug?: string,
) {
  const channel_id = slug
    ? (await customerMessage(tx, ctx, slug, id)).channel_id
    : (await administerMessage(tx, ctx, id)).id
  const service = await tx
    .selectFrom('service_channels')
    .selectAll()
    .where('id', '=', channel_id)
    .forShare()
    .executeTakeFirstOrThrow()
  const row = await tx
    .selectFrom('channel_messages')
    .selectAll()
    .where('id', '=', id)
    .forUpdate()
    .executeTakeFirstOrThrow()
  checkVersion(row.version, version)
  if (slug && row.state !== 'QUARANTINED') throw new Problem('CONFLICT')
  const result = await attempt(tx, service, row, ctx.trace_id, actions, slug ? ctx : undefined)
  await audit(tx, ctx, {
    target_type: 'channel_message',
    target_id: id,
    action: slug ? 'channel.confirmed' : 'channel.retried',
    changes: { state: result.state },
  })
  return result
}
