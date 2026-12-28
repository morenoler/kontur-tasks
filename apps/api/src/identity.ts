import { identityRealms } from '../../../packages/adapters/src/federation.js'
import type { z } from 'zod'
import type * as schemas from '../../../packages/contracts/src/identity.js'
import { Problem } from '../../../packages/domain/src/errors.js'
import {
  createSession,
  identity,
  login,
  logout,
  sessionCookie,
  editProfile,
  type NewSession,
} from '../../../packages/domain/src/session.js'
import { confirmInvitation, inviteMember } from '../../../packages/domain/src/invitations.js'
import { changeMember, listMembers, listAudit } from '../../../packages/domain/src/members.js'
import { requestReset, resetPassword } from '../../../packages/domain/src/recovery.js'
import { isLoopback } from '../../../packages/adapters/src/config.js'
import { requireSession, type Routes, type HttpContext } from './http.js'

export function registerIdentity(routes: Routes) {
  const { db, config } = routes.services
  const secret = config.SESSION_SECRET
  const cookie = { path: '/', httpOnly: true, sameSite: 'lax', secure: !config.local } as const
  async function signIn(ctx: HttpContext, session: NewSession) {
    const profile = await identity(db, session)
    ctx.reply.setCookie(sessionCookie, session.token, { ...cookie, expires: session.expires_at })
    return profile
  }
  routes.identity('auth.options', async (ctx) => {
    const providers = identityRealms(config.IDENTITY_REALMS).some((realm) => realm.provider)
      ? { oidc_enabled: true }
      : {}
    if (!config.demo || !config.local || !isLoopback(ctx.req.ip)) return { ...providers, demo_enabled: false }
    const user = await db
      .selectFrom('users')
      .select('id')
      .where('email', '=', 'anna@north.test')
      .where('id', '=', '20000000-0000-4000-8000-000000000001')
      .where('state', '=', 'ACTIVE')
      .executeTakeFirst()
    return { ...providers, demo_enabled: Boolean(user) }
  })
  routes.identity('auth.login', async (ctx) => {
    const { email, password } = ctx.body as z.infer<typeof schemas.login>
    return signIn(ctx, await login(db, secret, ctx.req.ip, email, password))
  })
  routes.identity('auth.demo', async (ctx) => {
    if (!config.demo || !config.local || !isLoopback(ctx.req.ip)) throw new Problem('NOT_FOUND')
    const result = await db.transaction().execute(async (tx) => {
      const row = await tx
        .selectFrom('users')
        .select('id')
        .where('email', '=', 'anna@north.test')
        .where('state', '=', 'ACTIVE')
        .where('id', '=', '20000000-0000-4000-8000-000000000001')
        .forShare()
        .executeTakeFirst()
      if (!row) throw new Problem('NOT_FOUND')
      return createSession(tx, row.id, secret)
    })
    return signIn(ctx, result)
  })
  routes.identity('auth.me', (ctx) => identity(db, requireSession(ctx)))
  routes.identity('auth.update', async (ctx) => {
    const data = await editProfile(
      db,
      requireSession(ctx),
      ctx.body as z.infer<typeof schemas.profilePatch>,
      ctx.version!,
      ctx.key!,
    )
    ctx.reply.header('ETag', '"' + data.user.version + '"')
    return data
  })
  routes.identity('auth.logout', async (ctx) => {
    await logout(db, requireSession(ctx))
    ctx.reply.clearCookie(sessionCookie, cookie)
  })
  routes.identity('auth.requestReset', async (ctx) => {
    const { email } = ctx.body as z.infer<typeof schemas.requestReset>
    await requestReset(db, secret, email)
    return { accepted: true }
  })
  routes.identity('auth.reset', async (ctx) => {
    const { token, password } = ctx.body as z.infer<typeof schemas.reset>
    await resetPassword(db, token, password)
    ctx.reply.clearCookie(sessionCookie, cookie)
  })
  routes.identity('auth.accept', async (ctx) => {
    const session = await confirmInvitation(
      db,
      secret,
      ctx.session,
      ctx.body as z.infer<typeof schemas.acceptInvitation>,
      ctx.req.id,
    )
    return signIn(ctx, session)
  })
  routes.tenant('organization.members', ({ tx, actor, query }) =>
    listMembers(tx, actor, secret, query as z.infer<typeof schemas.memberQuery>),
  )
  routes.tenant('organization.invite', ({ tx, actor, body }) =>
    inviteMember(tx, actor, secret, body as z.infer<typeof schemas.invite>),
  )
  routes.tenant('organization.editMember', ({ tx, actor, body, params, version }) =>
    changeMember(tx, actor, params.id!, version!, body as z.infer<typeof schemas.memberPatch>),
  )
  routes.tenant('organization.leave', async ({ tx, actor, params, version }) => {
    await changeMember(tx, actor, params.id!, version!, {}, true)
  })
  routes.tenant('organization.audit', ({ tx, actor, query }) =>
    listAudit(tx, actor, secret, query as z.infer<typeof schemas.auditQuery>),
  )
}
