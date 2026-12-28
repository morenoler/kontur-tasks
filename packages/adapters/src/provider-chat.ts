import { z } from 'zod'
import { chatEvent, type ChatEvent } from '../../contracts/src/provider-actions.js'
import { invalid, Problem } from '../../domain/src/errors.js'

const text = z.string().trim().min(1)
const code = text.regex(/^[\w-]{1,80}$/)
const slack = z.object({
  type: z.literal('event_callback'),
  team_id: code,
  event_id: text,
  project_id: z.uuid().optional(),
  event: z.object({
    type: z.enum(['app_mention', 'message']),
    user: code,
    channel: code,
    ts: text.regex(/^\d+\.\d+$/),
    text,
    bot_id: z.never().optional(),
    subtype: z.never().optional(),
  }),
})
const challenge = z.object({ type: z.literal('url_verification'), challenge: text.max(255) })
const teams = z.object({
  type: z.literal('message'),
  id: text,
  project_id: z.uuid().optional(),
  timestamp: z.iso.datetime({ offset: true }),
  from: z.object({ aadObjectId: text.optional(), id: text }),
  text,
  channelData: z.object({
    team: z.object({ id: text, aadGroupId: text.optional() }),
    channel: z.object({ id: text }),
  }),
})
type Chat = { provider: 'SLACK' | 'TEAMS'; external_account: string; project_scope: string[] }
type Message = {
  external_user: string
  event_id: string
  message_id: string
  message_url: string
  message_text: string
  project_id?: string
}

function normalize(chat: Chat, source: Message): ChatEvent {
  const project_id =
    source.project_id ?? (chat.project_scope.length === 1 ? chat.project_scope[0] : undefined)
  const text = source.message_text.replace(/^(?:<@[A-Za-z0-9]+>|<at>[^<]+<\/at>)\s*/i, '').trim()
  const base = { event_id: source.event_id, external_user: source.external_user, project_id }
  let result
  if (/^\/?transition(?:\s|$)/i.test(text)) {
    const [, issue_id, version, transition_id, resolution_id, excess] = text.split(/\s+/)
    if (excess) invalid('transition')
    result = chatEvent.safeParse({
      ...base,
      action: 'TRANSITION',
      issue_id,
      issue_version: Number(version),
      transition: { transition_id, fields: { resolution_id } },
    })
  } else
    result = chatEvent.safeParse({
      ...base,
      action: 'MESSAGE',
      message_text: text.replace(/^\/?task\s+/i, ''),
      message_id: source.message_id,
      message_url: source.message_url,
    })
  if (!result.success) invalid('event')
  return result.data
}
export function chatMessage(chat: Chat, value: unknown, now = Date.now()): ChatEvent | { challenge: string } {
  const normalized = chatEvent.safeParse(value)
  if (normalized.success) return normalized.data
  if (chat.provider === 'SLACK') {
    const setup = challenge.safeParse(value)
    if (setup.success) return { challenge: setup.data.challenge }
    const parsed = slack.safeParse(value)
    if (!parsed.success) invalid('event')
    const { team_id, event, event_id, project_id } = parsed.data
    if (team_id !== chat.external_account) throw new Problem('FORBIDDEN')
    return normalize(chat, {
      external_user: event.user,
      event_id,
      project_id,
      message_id: event.channel + ':' + event.ts,
      message_url:
        'https://app.slack.com/client/' +
        team_id +
        '/' +
        event.channel +
        '/thread/' +
        event.channel +
        '-' +
        event.ts,
      message_text: event.text,
    })
  }
  const parsed = teams.safeParse(value)
  if (!parsed.success) invalid('event')
  const { channelData, id, from, timestamp, project_id } = parsed.data
  if (Math.abs(Date.parse(timestamp) - now) > 300000) throw new Problem('UNAUTHENTICATED')
  if ((channelData.team.aadGroupId ?? channelData.team.id) !== chat.external_account)
    throw new Problem('FORBIDDEN')
  const channel = channelData.channel.id
  const event_id = channel + ':' + id
  return normalize(chat, {
    external_user: from.aadObjectId ?? from.id,
    event_id,
    message_id: event_id,
    project_id,
    message_url:
      'https://teams.microsoft.com/l/message/' + encodeURIComponent(channel) + '/' + encodeURIComponent(id),
    message_text: parsed.data.text,
  })
}
