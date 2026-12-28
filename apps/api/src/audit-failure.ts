import type { FastifyRequest } from 'fastify'
import { type Operation, id } from '../../../packages/contracts/src/base.js'
import { audit } from '../../../packages/domain/src/audit.js'
import { asMember } from '../../../packages/domain/src/context.js'
import { authenticate, sessionCookie, type SignedIn } from '../../../packages/domain/src/session.js'
import type { Services } from './services.js'
import { safeError } from './errors.js'

export async function auditFailure(
  services: Services,
  op: Operation,
  req: FastifyRequest,
  error: unknown,
  actor?: SignedIn | null,
) {
  if (op.method === 'GET' || op.read || !op.path.includes('{tenant_id}')) return
  const restricted =
    op.scope === 'administrator' ||
    (op.id.startsWith('form.') && op.scope !== 'form') ||
    op.id.startsWith('security.') ||
    op.id.startsWith('projectField.') ||
    op.id.startsWith('permission.') ||
    ['project.archive', 'project.restore'].includes(op.id) ||
    ['project.create', 'project.edit', 'project.assignments', 'organization.leave'].includes(op.id)
  if (!restricted) return
  const params = req.params as Record<string, string>
  const tenant_id = params.tenant_id
  if (!tenant_id || !id.safeParse(tenant_id).success) return
  const failure = safeError(error)
  if (failure.status === 401 || failure.status === 503) return
  const { db, config } = services
  // The domain transaction has already rolled back. Only audit a verified member
  // of this tenant, using the route definition instead of sensitive request data.
  try {
    const session = actor ?? (await authenticate(db, req.cookies[sessionCookie], config.SESSION_SECRET))
    if (!session) return
    await asMember(db, { user_id: session.user_id, tenant_id, trace_id: req.id }, async (tx, ctx) => {
      const target_type = op.id.startsWith('organization.')
        ? op.id === 'organization.invite'
          ? 'invitation'
          : 'membership'
        : op.id.split('.')[0]!
      const target_id = failure.status !== 404 && id.safeParse(params.id).success ? params.id! : null
      await audit(tx, ctx, {
        target_type,
        target_id,
        action: op.id + '.failed',
        subject_id: ctx.user_id,
        outcome: [403, 404].includes(failure.status) ? 'DENIED' : 'ERROR',
        changes: { code: failure.code },
      })
    })
  } catch {
    // Infrastructure failures and users outside this organization must not change the client's response.
    if (failure.status !== 404)
      console.warn(
        JSON.stringify({
          time: new Date().toISOString(),
          severity: 'WARN',
          trace_id: req.id,
          operation: 'audit.unavailable',
          result: 'ERROR',
        }),
      )
  }
}
