import { z } from 'zod'
import { maxHookBytes } from '../../contracts/src/integrations.js'
import { Problem } from '../../domain/src/errors.js'
import { html } from '../../domain/src/release-notes.js'

type Auth = { access_token: string; external_account: string }
export type ProviderAction =
  | {
      provider: 'CONFLUENCE'
      auth: Auth
      destination: string
      title: string
      format: 'MARKDOWN' | 'HTML'
      content: string
    }
  | { provider: 'SLACK' | 'TEAMS'; auth: Auth; destination: string; content: string }
export type ProviderResponse = { status: number; url?: string }
export type ProviderTransport = (
  action: ProviderAction,
  deliveryId: string,
  signal: AbortSignal,
) => Promise<ProviderResponse>

function build(action: ProviderAction) {
  const account = action.auth.external_account
  if (
    !/^[a-zA-Z0-9_-]+$/.test(account) ||
    !action.destination ||
    !/^[a-zA-Z0-9.:@_-]+$/.test(action.destination) ||
    /^\.+$/.test(action.destination)
  )
    throw new Problem('VALIDATION_ERROR')
  const channel = encodeURIComponent(action.destination)
  switch (action.provider) {
    case 'CONFLUENCE':
      return {
        url: 'https://api.atlassian.com/ex/confluence/' + account + '/wiki/api/v2/pages',
        body: {
          spaceId: action.destination,
          status: 'draft',
          title: action.title,
          body: {
            representation: 'storage',
            value: action.format === 'HTML' ? action.content : '<pre>' + html(action.content) + '</pre>',
          },
        },
      }
    case 'SLACK':
      return {
        url: 'https://slack.com/api/chat.postMessage',
        body: {
          channel: action.destination,
          text: action.content.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'),
          mrkdwn: false,
          unfurl_links: false,
          unfurl_media: false,
        },
      }
    case 'TEAMS':
      return {
        url: 'https://graph.microsoft.com/v1.0/teams/' + account + '/channels/' + channel + '/messages',
        body: { body: { contentType: 'text', content: action.content } },
      }
  }
}
const draft = z.object({
  id: z.string(),
  status: z.literal('draft'),
  _links: z.object({ base: z.string().optional(), webui: z.string().optional() }),
})
const slack = z.object({ ok: z.boolean(), error: z.string().optional() })

async function responseJson(response: Response) {
  const reader = response.body?.getReader()
  if (!reader) throw new Error('Empty provider response')
  let length = 0
  const chunks: Uint8Array[] = []
  try {
    for (;;) {
      const step = await reader.read()
      if (step.done) break
      length += step.value.byteLength
      if (length > maxHookBytes) throw new Error('Provider response too large')
      chunks.push(step.value)
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}

export function createProviderTransport(fetcher: typeof fetch = fetch): ProviderTransport {
  return async (action, deliveryId, signal) => {
    const params = build(action)
    const body = JSON.stringify(params.body)
    if (Buffer.byteLength(body) > maxHookBytes) throw new Problem('PAYLOAD_TOO_LARGE')
    const response = await fetcher(params.url, {
      method: 'POST',
      redirect: 'manual',
      signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
      headers: {
        Authorization: 'Bearer ' + action.auth.access_token,
        'X-Delivery-Id': deliveryId,
        Accept: 'application/json',
        'Content-Type': 'application/json; charset=utf-8',
      },
      body,
    })
    const status = response.status
    if (!response.ok || action.provider === 'TEAMS') {
      await response.body?.cancel()
      return { status }
    }
    const data = await responseJson(response)
    if (action.provider === 'SLACK') {
      const ack = slack.parse(data)
      if (!ack.ok) return { status: ack.error === 'ratelimited' ? 429 : 422 }
      return { status }
    }
    const page = draft.parse(data)
    const base = page._links.base
    const path = page._links.webui ?? '/wiki/pages/edit-v2/' + encodeURIComponent(page.id)
    const url = new URL(path, base)
    if (
      url.protocol !== 'https:' ||
      url.port ||
      url.username ||
      url.password ||
      !url.hostname.endsWith('.atlassian.net') ||
      (base && new URL(base).origin !== url.origin)
    )
      throw new Error('Unverified draft URL')
    return { status, url: url.href }
  }
}
