import type { Tx } from '../../db/src/index.js'
import type { IncomingHttpHeaders } from 'node:http'
import type { Connection } from '../../contracts/src/integrations.js'
import {
  createConnection,
  connectionHealth,
  revokeConnection,
  type Service,
} from '../../domain/src/integrations.js'
import { Problem } from '../../domain/src/errors.js'
import { authorizeExport, createExport, downloadExport } from '../../domain/src/exports.js'
import { previewCsv } from '../../domain/src/csv-import.js'
import { prepareSheet } from '../../domain/src/sheets.js'
import {
  prepareMessage,
  subscribePush,
  pushSubscription,
  unsubscribePush,
} from '../../domain/src/channels.js'
import { sendHook, validateSignature } from './integration-security.js'
import { chatMessage } from './provider-chat.js'
import { repositoryEvents } from './provider-git.js'
import type { ProviderTransport } from './provider-requests.js'
import type { Mailer } from './mail.js'
import type { PushSender } from './web-push.js'
import type { updateValues } from './sheets.js'

const operations = [
  'authorize',
  'validate',
  'pull_page',
  'consume_event',
  'execute',
  'health',
  'revoke',
] as const
type Operation = (typeof operations)[number]
type Handler = (...args: never[]) => unknown
type Provider = Connection['provider']
function unsupported(..._args: unknown[]): never {
  throw new Problem('METHOD_NOT_ALLOWED')
}
const disabled = {
  authorize: unsupported,
  validate: unsupported,
  pull_page: unsupported,
  consume_event: unsupported,
  execute: unsupported,
  health: unsupported,
  revoke: unsupported,
}

/** The capability map is built from the same functions used at runtime.
 * There is no implicit fallback from one provider to another. */
function adapter<T extends Partial<Record<Operation, Handler>>>(ports: T) {
  const manifest = Object.fromEntries(operations.map((key) => [key, !!ports[key]])) as Record<
    Operation,
    boolean
  >
  return { ...disabled, ...ports, manifest } as Omit<typeof disabled, keyof T> &
    T & { manifest: Record<Operation, boolean> }
}

function connected(provider: Provider) {
  return {
    authorize: (...args: Parameters<typeof createConnection>) => {
      if (args[3].provider !== provider) throw new Problem('FORBIDDEN')
      return createConnection(...args)
    },
    validate: (secret: string, body: Buffer, headers: IncomingHttpHeaders) =>
      validateSignature(provider, secret, body, headers),
    health: connectionHealth,
    revoke: revokeConnection,
  }
}
function repository(provider: 'GITHUB' | 'GITLAB') {
  return adapter({
    ...connected(provider),
    consume_event: (service: Service, headers: IncomingHttpHeaders, value: unknown) =>
      repositoryEvents({ ...service, provider }, headers, value),
  })
}
function dispatch(provider: 'SLACK' | 'TEAMS' | 'CONFLUENCE') {
  return (transport: ProviderTransport, ...args: Parameters<ProviderTransport>) => {
    if (args[0].provider !== provider) throw new Problem('FORBIDDEN')
    return transport(...args)
  }
}
function chat(provider: 'SLACK' | 'TEAMS') {
  return adapter({
    ...connected(provider),
    execute: dispatch(provider),
    consume_event: (service: Service, _headers: IncomingHttpHeaders, value: unknown) =>
      chatMessage({ ...service, provider }, value),
  })
}
export const adapters = {
  GITHUB: repository('GITHUB'),
  GITLAB: repository('GITLAB'),
  SLACK: chat('SLACK'),
  TEAMS: chat('TEAMS'),
  WEBHOOK: adapter({ ...connected('WEBHOOK'), consume_event: () => undefined, execute: sendHook }),
  CONFLUENCE: adapter({ ...connected('CONFLUENCE'), execute: dispatch('CONFLUENCE') }),
  SHEETS: adapter({
    ...connected('SHEETS'),
    validate: prepareSheet,
    execute: (write: ReturnType<typeof updateValues>, ...args: Parameters<ReturnType<typeof updateValues>>) =>
      write(...args),
  }),
  SMTP: adapter({
    validate: prepareMessage,
    execute: (send: Mailer, ...args: Parameters<Mailer>) => send(...args),
  }),
  PUSH: adapter({
    authorize: subscribePush,
    validate: prepareMessage,
    execute: (send: PushSender, ...args: Parameters<PushSender>) => send(...args),
    health: pushSubscription,
    revoke: unsubscribePush,
  }),
  FILES: adapter({
    authorize: authorizeExport,
    validate: previewCsv,
    pull_page: downloadExport,
    execute: createExport,
  }),
}
export function providerManifest() {
  return Object.entries(adapters).map(([provider, item]) => ({ provider, ...item.manifest }))
}
export async function adapterFor(tx: Tx, id: string) {
  const row = await tx.selectFrom('connections').select('provider').where('id', '=', id).executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  return adapters[row.provider]
}
