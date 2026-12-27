import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { withTenant, type Db } from '../../db/src/index.js'
import { audit } from './audit.js'
import { Problem } from './errors.js'
import { emitEvent } from './events.js'
import { hashPassword, validPassword } from './password.js'

const name = z
  .string()
  .trim()
  .min(1)
  .refine((value) => Array.from(value).length <= 160 && !/\p{Cc}/u.test(value))
const details = z.strictObject({
  slug: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
  tenantName: name,
  email: z.string().trim().toLowerCase().pipe(z.email().max(320)),
  name,
  password: z.string().refine(validPassword),
})

export type OwnerInput = z.input<typeof details>

/** Trusted operator entry point. Never expose this one-time command as a registration route. */
export async function createFirstOwner(
  db: Db,
  input: OwnerInput,
): Promise<{ tenant_id: string; user_id: string }> {
  const validated = details.safeParse(input)
  if (!validated.success) throw new Problem('VALIDATION_ERROR')
  const { slug, tenantName, email, name, password } = validated.data
  const password_hash = await hashPassword(password)
  const existing = await db.selectFrom('tenants').select('id').where('slug', '=', slug).executeTakeFirst()
  const tenant_id = existing?.id ?? randomUUID()
  return withTenant(db, tenant_id, async (tx) => {
    // The unique slug serializes the creation race. A pre-existing tenant is locked until commit.
    const tenant = existing
      ? await tx
          .selectFrom('tenants')
          .select(['state', 'name'])
          .where('id', '=', tenant_id)
          .where('slug', '=', slug)
          .forUpdate()
          .executeTakeFirst()
      : await tx
          .insertInto('tenants')
          .values({ id: tenant_id, slug, name: tenantName })
          .onConflict((conflict) => conflict.column('slug').doNothing())
          .returning(['state', 'name'])
          .executeTakeFirst()
    if (!tenant || tenant.name !== tenantName || tenant.state !== 'ACTIVE') throw new Problem('CONFLICT')
    const owner = await tx
      .selectFrom('memberships')
      .select('id')
      .where('tenant_id', '=', tenant_id)
      .where('role', '=', 'owner')
      .executeTakeFirst()
    if (owner) throw new Problem('CONFLICT')

    // An existing global identity must be invited. Bootstrap must never reset a password or promote it.
    const user = await tx
      .insertInto('users')
      .values({ email, name, password_hash, email_verified_at: new Date() })
      .onConflict((conflict) => conflict.column('email').doNothing())
      .returning('id')
      .executeTakeFirst()
    if (!user) throw new Problem('CONFLICT')
    const membership = await tx
      .insertInto('memberships')
      .values({ tenant_id, user_id: user.id, role: 'owner' })
      .returning(['id', 'version'])
      .executeTakeFirstOrThrow()
    const trace_id = randomUUID()
    await audit(
      tx,
      { user_id: user.id, tenant_id, trace_id },
      {
        action: 'owner.bootstrap',
        target_type: 'membership',
        target_id: membership.id,
        subject_id: user.id,
        changes: { role: 'owner' },
      },
    )
    await emitEvent(tx, {
      tenant_id,
      actor_id: user.id,
      aggregate_type: 'membership',
      aggregate_id: membership.id,
      aggregate_version: membership.version,
      event_type: 'membership.created',
      correlation_id: trace_id,
      payload: { role: 'owner', user_id: user.id },
    })
    return { tenant_id, user_id: user.id }
  })
}
