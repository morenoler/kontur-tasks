import { sql } from 'kysely'
import type {} from '../../db/src/integrations-schema.js'
import type { Tx } from '../../db/src/index.js'
import type {
  ChatEvent,
  ChatNotify,
  ChatProposal,
  ChatRequestQuery,
  ChatConfirm,
} from '../../contracts/src/provider-actions.js'
import {
  activeConnection,
  changedAt,
  checkScope,
  integrationCredentials,
  type IntegrationVault,
  type Service,
} from './integrations.js'
import { activeContext, type Context } from './context.js'
import { requireIssue, requireProject } from './permissions.js'
import { activeService, assertServiceOwner, isChat } from './provider-access.js'
import { checkVersion, invalid, Problem } from './errors.js'
import { audit } from './audit.js'
import { paging } from './members.js'
import { createIssue } from './issues.js'
import { transitionIssue } from './transitions.js'
import { queueProviderAction } from './provider-deliveries.js'

async function subject(tx: Tx, connection_id: string, external: string) {
  const mapped = await tx
    .selectFrom('external_mappings')
    .select('local_id')
    .where('kind', '=', 'USER')
    .where('connection_id', '=', connection_id)
    .where('external_id', '=', external)
    .executeTakeFirst()
  if (!mapped) throw new Problem('FORBIDDEN')
  return mapped.local_id
}

function messageUrl(service: Service, input: string) {
  const url = new URL(input)
  const valid =
    service.provider === 'SLACK'
      ? (url.hostname === 'app.slack.com' &&
          url.pathname.startsWith('/client/' + service.external_account + '/')) ||
        (/^[a-z0-9-]+\.slack\.com$/.test(url.hostname) && url.pathname.startsWith('/archives/'))
      : url.hostname === 'teams.microsoft.com' && url.pathname.startsWith('/l/message/')
  if (!valid) invalid('message_url')
  return url.origin + url.pathname
}

/** Caller has validated the exact request bytes and holds the service lock.
 * A chat account never acts as the administrator who installed the app. */
export async function consumeChat(tx: Tx, owner: Context, c: Service, event: ChatEvent, digest: string) {
  if (!isChat(c.provider)) throw new Problem('NOT_FOUND')
  const tenant_id = c.tenant_id,
    connection_id = c.id,
    project_id = event.project_id
  checkScope(c, project_id)
  if ((await requireProject(tx, owner, project_id)).archived_at) throw new Problem('CONFLICT')
  const user_id = await subject(tx, c.id, event.external_user)
  const actor = await activeContext(tx, { tenant_id, user_id, trace_id: owner.trace_id })
  await requireProject(
    tx,
    actor,
    project_id,
    event.action === 'MESSAGE' ? 'issue.create' : 'issue.transition',
  )
  if (event.action === 'TRANSITION') {
    const issue = await requireIssue(tx, actor, event.issue_id, 'issue.transition')
    if (issue.project_id !== project_id) throw new Problem('NOT_FOUND')
  }
  const previous = await tx
    .selectFrom('inbound_events')
    .select(['id', 'digest', 'state'])
    .where('connection_id', '=', c.id)
    .where('external_id', '=', event.event_id)
    .executeTakeFirst()
  if (previous) {
    if (previous.digest !== digest) throw new Problem('KEY_REUSED')
    return { id: previous.id, state: previous.state }
  }
  const ack = await tx
    .insertInto('inbound_events')
    .values({
      tenant_id,
      connection_id,
      external_id: event.event_id,
      digest,
      state: event.action === 'MESSAGE' ? 'ACCEPTED' : 'APPLIED',
    })
    .returning(['id', 'state'])
    .executeTakeFirstOrThrow()
  if (event.action === 'TRANSITION') {
    await transitionIssue(tx, actor, event.issue_id, event.transition, event.issue_version)
  } else {
    const proposal = await tx
      .insertInto('chat_proposals')
      .values({
        tenant_id,
        connection_id,
        project_id,
        user_id,
        inbound_id: ack.id,
        external_user: event.external_user,
        message_id: event.message_id,
        message_url: messageUrl(c, event.message_url),
        message_text: event.message_text,
        issue_id: null,
      })
      .onConflict((conflict) => conflict.doNothing())
      .returning('id')
      .executeTakeFirst()
    if (!proposal) {
      ack.state = 'IGNORED'
      await tx
        .updateTable('inbound_events')
        .set({ ...changedAt, state: ack.state })
        .where('id', '=', ack.id)
        .execute()
    }
  }
  await tx
    .updateTable('connections')
    .set({ last_sync_at: sql<Date>`clock_timestamp()` })
    .where('id', '=', connection_id)
    .execute()
  return ack
}

export async function listProposals(tx: Tx, ctx: Context, secret: string, query: ChatRequestQuery) {
  if (query.project_id) await requireProject(tx, ctx, query.project_id, 'issue.create')
  const page = paging(ctx, secret, 'chat-requests', query),
    after = page.position<string>()
  const rows =
    await sql<ChatProposal>`SELECT q.id,q.version::float8 AS version,q.message_url,q.message_text,q.project_id,c.provider
 FROM public.chat_proposals q JOIN public.connections c ON c.tenant_id=q.tenant_id AND c.id=q.connection_id
 JOIN public.projects p ON p.tenant_id=q.tenant_id AND p.id=q.project_id
 JOIN public.project_access pm ON pm.tenant_id=p.tenant_id AND pm.project_id=p.id AND pm.user_id=q.user_id
 JOIN public.external_mappings a ON a.tenant_id=q.tenant_id AND a.connection_id=c.id AND a.kind='USER' AND a.local_id=q.user_id AND a.external_id=q.external_user
 WHERE q.user_id=${ctx.user_id}::uuid AND q.issue_id IS NULL AND p.archived_at IS NULL
 AND ${activeService(ctx, sql`q.project_id`)} AND 'write'=ANY(c.scopes) AND c.provider IN ('SLACK','TEAMS')
 AND pm.role<>'guest' AND NOT ('issue.create'=ANY(pm.denies)) AND (pm.role IN ('member','project_admin') OR 'issue.create'=ANY(pm.allows))
 ${query.project_id ? sql`AND q.project_id=${query.project_id}::uuid` : sql``}
 ${after ? sql`AND q.id>${after}::uuid` : sql``} ORDER BY q.id LIMIT ${page.size + 1}`.execute(tx)
  return page.finish(rows.rows, (row) => row.id)
}
export async function authorizeProposal(tx: Tx, ctx: Context, id: string, projectId: string, lock = false) {
  const proposal = await tx
    .selectFrom('chat_proposals')
    .selectAll()
    .where('id', '=', id)
    .where('user_id', '=', ctx.user_id)
    .$if(lock, (q) => q.forUpdate())
    .executeTakeFirst()
  if (!proposal || proposal.project_id !== projectId) throw new Problem('NOT_FOUND')
  const c = await activeConnection(tx, proposal.connection_id, 'write')
  if (!isChat(c.provider) || (await subject(tx, c.id, proposal.external_user)) !== ctx.user_id)
    throw new Problem('FORBIDDEN')
  await assertServiceOwner(tx, ctx, c, projectId)
  await requireProject(tx, ctx, projectId, 'issue.create')
  if (proposal.issue_id) await requireIssue(tx, ctx, proposal.issue_id)
  return { proposal, provider: c.provider }
}

export async function confirmProposal(
  tx: Tx,
  ctx: Context,
  id: string,
  input: ChatConfirm,
  version?: number,
) {
  const { project_id, ...request } = input
  const { proposal, provider } = await authorizeProposal(tx, ctx, id, project_id, true)
  checkVersion(proposal.version, version)
  if (proposal.issue_id) throw new Problem('CONFLICT')
  const issue = await createIssue(tx, ctx, project_id, request)
  await tx
    .insertInto('external_issue_links')
    .values({
      tenant_id: ctx.tenant_id,
      connection_id: proposal.connection_id,
      issue_id: issue.id,
      external_id: proposal.message_id,
      kind: 'MESSAGE',
      url: proposal.message_url,
      title: provider === 'SLACK' ? 'Slack' : 'Microsoft Teams',
    })
    .execute()
  await tx
    .updateTable('chat_proposals')
    .set({ ...changedAt, issue_id: issue.id })
    .where('id', '=', id)
    .execute()
  await tx
    .updateTable('inbound_events')
    .set({ ...changedAt, state: 'APPLIED' })
    .where('id', '=', proposal.inbound_id)
    .execute()
  await audit(tx, ctx, {
    target_type: 'issue',
    target_id: issue.id,
    action: 'chat.confirm',
    changes: { proposal_id: id },
  })
  return { issue_id: issue.id, key: issue.key }
}

export async function loadNotification(
  tx: Tx,
  ctx: Context,
  vault: IntegrationVault,
  issueId: string,
  input: ChatNotify,
) {
  const issue = await requireIssue(tx, ctx, issueId, 'comment.shared')
  const c = await activeConnection(tx, input.connection_id, 'send')
  if (!isChat(c.provider)) throw new Problem('NOT_FOUND')
  const owner = await assertServiceOwner(tx, ctx, c, issue.project_id)
  await requireIssue(tx, owner, issueId)
  if (c.owner_id !== ctx.user_id) {
    const mapped = await tx
      .selectFrom('external_mappings')
      .select('id')
      .where('kind', '=', 'USER')
      .where('connection_id', '=', c.id)
      .where('local_id', '=', ctx.user_id)
      .executeTakeFirst()
    if (!mapped) throw new Problem('FORBIDDEN')
  }
  if (!/^[A-Za-z0-9_-]+$/.test(c.external_account) || /^\.+$/.test(input.destination)) invalid('destination')
  const data = await integrationCredentials(tx, vault, c)
  if (!data.access_token) throw new Problem('FORBIDDEN')
  const current = await tx
    .selectFrom('issues')
    .select(['key', 'summary'])
    .where('id', '=', issueId)
    .executeTakeFirstOrThrow()
  return {
    project_id: issue.project_id,
    action: {
      provider: c.provider,
      destination: input.destination,
      content: current.key + ' · ' + current.summary,
      auth: { external_account: c.external_account, access_token: data.access_token },
    },
  }
}

export async function notifyChat(
  tx: Tx,
  ctx: Context,
  vault: IntegrationVault,
  issueId: string,
  input: ChatNotify,
) {
  const { project_id } = await loadNotification(tx, ctx, vault, issueId, input)
  const delivery_id = await queueProviderAction(tx, ctx, {
    ...input,
    project_id,
    operation: 'NOTIFY',
    issue_id: issueId,
    preview_id: null,
  })
  return { delivery_id }
}
