import { sql, type ColumnType, type Generated } from 'kysely'
import { withTenant, type Db, type Tx } from '../../db/src/index.js'
import { audit, type Subject } from './audit.js'
import { requireManager, type Context } from './context.js'
import { checkVersion, invalid, Problem } from './errors.js'
import { emitEvent } from './events.js'

export const standardLimits = { read: 300, write: 60, search: 20, public_form: 10 } as const
type Field = keyof typeof standardLimits
type Bucket = Exclude<Field, 'public_form'>
type Quotas = Record<Field, number>
type LimitSettings = Quotas & { version: number }

type TenantRow = {
  id: Generated<string>
  tenant_id: string
  created_at: Generated<Date>
  updated_at: Generated<Date>
  version: ColumnType<string, number | undefined, number>
}
declare module '../../db/src/index.js' {
  interface DB {
    rate_limits: TenantRow & { [K in Field]: Generated<number> }
    rate_windows: TenantRow & {
      user_id: string
      kind: Bucket
      samples: Generated<Date[]>
    }
  }
}

/** Call before opening the business transaction. An aborted command still consumes quota. */
export async function consumeLimit(db: Db, ctx: Subject, kind: Bucket): Promise<void> {
  const wait = await withTenant(db, ctx.tenant_id, async (tx) => {
    const result = await sql<{ retry: number }>`
      SELECT public.consume_request_limit(${ctx.user_id}::uuid, ${kind}) AS retry
    `.execute(tx)
    return result.rows[0]!.retry
  })
  if (wait < 0) throw new Problem('NOT_FOUND')
  if (wait > 0) throw new Problem('RATE_LIMITED', [], wait)
}

function settings({
  read,
  write,
  search,
  public_form,
  version,
}: Record<Field, number | null> & { version: string | null }): LimitSettings {
  return {
    read: read ?? standardLimits.read,
    write: write ?? standardLimits.write,
    search: search ?? standardLimits.search,
    public_form: public_form ?? standardLimits.public_form,
    version: Number(version ?? 1),
  }
}

export async function getLimits(tx: Tx, ctx: Context): Promise<LimitSettings> {
  requireManager(ctx)
  const row = await tx
    .selectFrom('tenants as t')
    .leftJoin('rate_limits as r', 'r.tenant_id', 't.id')
    .select(['r.read', 'r.write', 'r.search', 'r.public_form', 'r.version'])
    .where('t.id', '=', ctx.tenant_id)
    .where('t.state', '=', 'ACTIVE')
    .where('t.access_revision', '=', ctx.access_revision)
    .executeTakeFirst()
  if (!row) throw new Problem('CONFLICT')
  return settings(row)
}

export async function setLimits(
  tx: Tx,
  ctx: Context,
  patch: Partial<Quotas>,
  version?: number,
): Promise<LimitSettings> {
  requireManager(ctx)
  if (!patch || typeof patch !== 'object' || Array.isArray(patch) || Object.keys(patch).length === 0)
    invalid('limits')
  for (const [field, value] of Object.entries(patch)) {
    if (
      !Object.hasOwn(standardLimits, field) ||
      !Number.isInteger(value) ||
      value < 1 ||
      value > 5 * standardLimits[field as Field]
    )
      invalid(field)
  }
  // Serialize against revocation by the tenant administrator, including a change
  // committed between the request's initial membership check and this command.
  const tenant = await tx
    .selectFrom('tenants')
    .select('access_revision')
    .where('id', '=', ctx.tenant_id)
    .where('state', '=', 'ACTIVE')
    .forShare()
    .executeTakeFirst()
  if (!tenant || ctx.access_revision !== tenant.access_revision) throw new Problem('CONFLICT')

  await tx
    .insertInto('rate_limits')
    .values({ tenant_id: ctx.tenant_id })
    .onConflict((conflict) => conflict.column('tenant_id').doNothing())
    .execute()
  const current = await tx
    .selectFrom('rate_limits')
    .selectAll()
    .where('tenant_id', '=', ctx.tenant_id)
    .forUpdate()
    .executeTakeFirstOrThrow()
  const before = settings(current)
  checkVersion(before.version, version)
  if (Object.entries(patch).every(([field, value]) => before[field as Field] === value)) return before
  const updated = await tx
    .updateTable('rate_limits')
    .set({ ...patch, version: before.version + 1, updated_at: new Date() })
    .where('tenant_id', '=', ctx.tenant_id)
    .returningAll()
    .executeTakeFirstOrThrow()
  const after = settings(updated)
  const action = 'rate_limits.updated'
  await audit(tx, ctx, {
    target_type: 'rate_limits',
    target_id: current.id,
    action,
    changes: { before, after },
  })
  await emitEvent(tx, {
    tenant_id: ctx.tenant_id,
    actor_id: ctx.user_id,
    aggregate_type: 'rate_limits',
    aggregate_id: current.id,
    aggregate_version: after.version,
    event_type: action,
    correlation_id: ctx.trace_id,
  })
  return after
}
