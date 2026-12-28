import type { FastifyRequest } from 'fastify'
import { FormAccess } from '../../../packages/domain/src/form-access.js'
import { Problem } from '../../../packages/domain/src/errors.js'
import { authenticate, sessionCookie, type SignedIn } from '../../../packages/domain/src/session.js'
import { consumeLimit } from '../../../packages/domain/src/rate-limits.js'
import type { Services } from './services.js'

export const formGrants = new WeakMap<FastifyRequest, { access: FormAccess; session: SignedIn | null }>()
// Run before payload parsing or CSRF checks so an unknown bearer cannot
// distinguish missing resources, bad input and an existing private form.
export async function prepareForm(req: FastifyRequest, { db, config }: Services) {
  const operation = req.routeOptions.config.operationId
  if (operation !== 'form.read' && operation !== 'form.submit') return
  const { tenant_id, id } = req.params as Record<string, string>
  const token = req.headers['x-form-token']
  if (token === undefined && !req.cookies[sessionCookie]) throw new Problem('NOT_FOUND')

  const access = await FormAccess.open(
    db,
    tenant_id!,
    id!,
    token,
    config.SESSION_SECRET,
    operation === 'form.submit' ? req.ip : undefined,
  )
  const session = await authenticate(db, req.cookies[sessionCookie], config.SESSION_SECRET)
  if (session?.identity_org && session.identity_org !== tenant_id?.toLowerCase())
    throw new Problem('NOT_FOUND')
  if (token === undefined) {
    if (!session) throw new Problem('NOT_FOUND')
    const reader = { user_id: session.user_id, trace_id: req.id }
    await consumeLimit(db, { tenant_id: tenant_id!, ...reader }, operation === 'form.read' ? 'read' : 'write')
    if (operation === 'form.submit') await access.read(reader)
  }
  formGrants.set(req, { access, session })
}
