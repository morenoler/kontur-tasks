import { requireProject } from './permissions.js'
import { addInvitedMember } from './projects.js'
import type { ProjectRole } from '../../contracts/src/types.js'
import { randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import type { z } from 'zod'
import type { invite, acceptInvitation } from '../../contracts/src/identity.js'
import type { Invitation } from '../../contracts/src/types.js'
import {
  findInvitationTenant,
  withTenant,
  type Db,
  type MembershipRole,
  type Tx,
} from '../../db/src/index.js'
import { audit } from './audit.js'
import { type Context, requireManager } from './context.js'
import { Problem, invalid } from './errors.js'
import { emitEvent } from './events.js'
import { hashPassword } from './password.js'
import { createSession, DAY, digest, lockKey, lowerEmail, type SignedIn } from './session.js'
import { linkToken } from './recovery.js'

export async function inviteMember(
  tx: Tx,
  ctx: Context,
  secret: string,
  body: z.infer<typeof invite>,
): Promise<Invitation> {
  requireManager(ctx)
  const { tenant_id, user_id } = ctx
  const email = lowerEmail(body.email)
  if (
    (!body.project_id && body.roles.length !== 1) ||
    !['owner', 'admin', 'member', 'customer', 'guest'].includes(body.roles[0]!)
  )
    invalid('roles', 'UNSUPPORTED_ASSIGNMENT')
  const [orgRole, projectRole] = body.roles
  if (orgRole === 'guest' && !body.project_id) invalid('project_id', 'REQUIRED')
  if (body.project_id) {
    if (
      orgRole === 'customer' ||
      (orgRole === 'guest' && projectRole && projectRole !== 'guest') ||
      (orgRole !== 'guest' && projectRole && !['project_admin', 'member', 'viewer'].includes(projectRole))
    )
      invalid('roles', 'INCOMPATIBLE')
    await requireProject(tx, ctx, body.project_id, 'project.configure')
  }
  if (body.roles.includes('owner') && ctx.role !== 'owner') throw new Problem('FORBIDDEN')
  await lockKey(tx, 'invite:' + tenant_id + ':' + email)
  const existing = await tx
    .selectFrom('memberships as m')
    .innerJoin('users as u', 'u.id', 'm.user_id')
    .select('m.id')
    .where('u.email', '=', email)
    .where('m.tenant_id', '=', tenant_id)
    .executeTakeFirst()
  if (existing) throw new Problem('ALREADY_MEMBER')
  const now = new Date()
  const old = await tx
    .updateTable('invitations')
    .set({ revoked_at: now, updated_at: now, version: sql<string>`version + 1` })
    .where('email', '=', email)
    .where('tenant_id', '=', tenant_id)
    .where('revoked_at', 'is', null)
    .where('accepted_at', 'is', null)
    .returning(['id', 'version'])
    .execute()
  for (const entry of old) {
    await emitEvent(tx, {
      tenant_id,
      actor_id: user_id,
      aggregate_type: 'invitation',
      aggregate_id: entry.id,
      aggregate_version: entry.version,
      event_type: 'invitation.revoked',
      correlation_id: ctx.trace_id,
    })
    await audit(tx, ctx, { target_type: 'invitation', target_id: entry.id, action: 'invitation.revoked' })
  }
  const id = randomUUID()
  const expires_at = new Date(now.getTime() + 3 * DAY)
  await tx
    .insertInto('invitations')
    .values({
      id,
      tenant_id,
      email,
      roles: body.roles,
      project_id: body.project_id ?? null,
      digest: digest(linkToken(secret, 'invite', id)),
      invited_by: user_id,
      expires_at,
      revoked_at: null,
      accepted_at: null,
    })
    .execute()
  await audit(tx, ctx, {
    target_type: 'invitation',
    target_id: id,
    action: 'invitation.created',
    changes: { roles: body.roles },
  })
  await emitEvent(tx, {
    tenant_id,
    actor_id: user_id,
    aggregate_type: 'invitation',
    aggregate_id: id,
    aggregate_version: 1,
    event_type: 'invitation.created',
    correlation_id: ctx.trace_id,
  })
  return {
    id,
    email,
    roles: body.roles,
    project_id: body.project_id ?? null,
    expires_at: expires_at.toISOString(),
    version: 1,
  }
}

export async function confirmInvitation(
  db: Db,
  secret: string,
  session: SignedIn | null,
  body: z.infer<typeof acceptInvitation>,
  trace_id: string,
) {
  if (session?.identity_org) throw new Problem('FORBIDDEN')
  const hash = digest(body.token)
  const tenant_id = await findInvitationTenant(db, hash)
  if (!tenant_id) throw new Problem('LINK_EXPIRED')
  if (session && 'password' in body) throw new Problem('BAD_REQUEST')
  if (!session && !('password' in body)) throw new Problem('UNAUTHENTICATED')
  const password_hash = 'password' in body ? await hashPassword(body.password) : null
  return withTenant(db, tenant_id, async (tx) => {
    const ticket = await tx
      .selectFrom('invitations')
      .select(['id', 'email', 'roles', 'invited_by', 'project_id', 'version'])
      .where('digest', '=', hash)
      .where('revoked_at', 'is', null)
      .where('accepted_at', 'is', null)
      .where('expires_at', '>', sql<Date>`clock_timestamp()`)
      .forUpdate()
      .executeTakeFirst()
    if (!ticket) throw new Problem('LINK_EXPIRED')
    const role = ticket.roles[0] as MembershipRole
    const sender = await tx
      .selectFrom('memberships as m')
      .innerJoin('users as u', 'u.id', 'm.user_id')
      .innerJoin('tenants as t', 't.id', 'm.tenant_id')
      .select('m.role')
      .where('m.user_id', '=', ticket.invited_by)
      .where('m.state', '=', 'ACTIVE')
      .where('u.state', '=', 'ACTIVE')
      .where('t.state', '=', 'ACTIVE')
      .executeTakeFirst()
    if (!sender || !['owner', 'admin'].includes(sender.role) || (role === 'owner' && sender.role !== 'owner'))
      throw new Problem('LINK_EXPIRED')
    if (ticket.project_id)
      await requireProject(
        tx,
        { tenant_id, user_id: ticket.invited_by },
        ticket.project_id,
        'project.configure',
      )
    const existing = await tx
      .selectFrom('users')
      .select(['id', 'state'])
      .where('email', '=', ticket.email)
      .forShare()
      .executeTakeFirst()
    let user_id: string
    if (session) {
      if (!existing || existing.id !== session.user_id || existing.state !== 'ACTIVE')
        throw new Problem('FORBIDDEN')
      user_id = existing.id
    } else {
      if (existing) throw new Problem('CONFLICT')
      if (!password_hash || !('name' in body)) invalid('password', 'REQUIRED')
      const row = await tx
        .insertInto('users')
        .values({ name: body.name, email: ticket.email, email_verified_at: new Date(), password_hash })
        .returning('id')
        .executeTakeFirstOrThrow()
      user_id = row.id
    }
    const membership = await tx
      .insertInto('memberships')
      .values({ tenant_id, user_id, role })
      .onConflict((c) => c.columns(['tenant_id', 'user_id']).doNothing())
      .returning('id')
      .executeTakeFirst()
    if (!membership) throw new Problem('ALREADY_MEMBER')
    if (ticket.project_id)
      await addInvitedMember(
        tx,
        tenant_id,
        ticket.project_id,
        user_id,
        (ticket.roles[1] ?? (role === 'guest' ? 'guest' : 'member')) as ProjectRole,
        trace_id,
      )
    const now = new Date()
    const result = await tx
      .updateTable('invitations')
      .set({ accepted_at: now, updated_at: now, version: Number(ticket.version) + 1 })
      .where('id', '=', ticket.id)
      .where('expires_at', '>', sql<Date>`clock_timestamp()`)
      .executeTakeFirst()
    if (!result.numUpdatedRows) throw new Problem('LINK_EXPIRED')
    await audit(
      tx,
      { tenant_id, user_id, trace_id },
      {
        target_type: 'membership',
        target_id: membership.id,
        action: 'invitation.accepted',
        subject_id: user_id,
        changes: { role, invitation_id: ticket.id },
      },
    )
    await emitEvent(tx, {
      tenant_id,
      actor_id: user_id,
      aggregate_type: 'invitation',
      aggregate_id: ticket.id,
      aggregate_version: Number(ticket.version) + 1,
      event_type: 'invitation.accepted',
      correlation_id: trace_id,
    })
    await emitEvent(tx, {
      tenant_id,
      actor_id: user_id,
      aggregate_type: 'membership',
      aggregate_id: membership.id,
      aggregate_version: 1,
      event_type: 'membership.created',
      correlation_id: trace_id,
    })
    if (session)
      await tx.updateTable('sessions').set({ revoked_at: now }).where('id', '=', session.session_id).execute()
    return createSession(tx, user_id, secret)
  })
}
