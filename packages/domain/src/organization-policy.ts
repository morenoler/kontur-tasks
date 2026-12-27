import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import {
  organizationAction,
  organizationInput,
  type OrganizationAction,
  type OrganizationGrant,
  type OrganizationPolicy,
} from '../../contracts/src/policy.js'
import { manager, requireManager, type Context } from './context.js'
import { checkVersion, Problem, invalid } from './errors.js'
import { accessEvent, lockAccess } from './access.js'
import { validateRules } from './policy.js'

function revisions(tx: Tx, ctx: Context) {
  return tx
    .selectFrom('organization_policies')
    .where('tenant_id', '=', ctx.tenant_id)
    .select(['id', 'version'])
    .orderBy('version', 'desc')
    .limit(1)
}

export async function organizationPermissions(
  tx: Tx,
  ctx: Context,
): Promise<{ permissions: OrganizationAction[] }> {
  if (ctx.role === 'guest' || ctx.role === 'customer') return { permissions: [] }
  const decisions = await tx
    .selectFrom('organization_grants as gr')
    .where('gr.policy_id', '=', revisions(tx, ctx).clearSelect().select('id'))
    .where(
      sql<boolean>`(gr.user_id=${ctx.user_id}::uuid OR EXISTS(
      SELECT FROM public.groups g JOIN public.group_members gm ON gm.tenant_id=g.tenant_id AND gm.group_id=g.id
      WHERE g.id=gr.group_id AND g.tenant_id=gr.tenant_id AND g.active AND gm.user_id=${ctx.user_id}::uuid
    ))`,
    )
    .select(['gr.action', 'gr.effect'])
    .execute()
  const permissions = organizationAction.options.filter((action) => {
    const matches = decisions.filter((row) => row.action === action)
    if (matches.some((row) => row.effect === 'DENY')) return false
    return (action === 'project.create' && manager(ctx)) || matches.some((row) => row.effect === 'ALLOW')
  })
  return { permissions }
}

export async function requireOrganizationAction(tx: Tx, ctx: Context, action: OrganizationAction) {
  const { permissions } = await organizationPermissions(tx, ctx)
  if (!permissions.includes(action)) throw new Problem('FORBIDDEN')
}

export async function getOrganizationPolicy(
  tx: Tx,
  ctx: Context,
  version?: number,
): Promise<OrganizationPolicy> {
  requireManager(ctx)
  if (version === 1) return { version: 1, grants: [] }
  const query = revisions(tx, ctx)
  const revision = await (version ? query.where('version', '=', String(version)) : query).executeTakeFirst()
  if (!revision) {
    if (version) throw new Problem('NOT_FOUND')
    return { version: 1, grants: [] }
  }
  const rows = await tx
    .selectFrom('organization_grants')
    .select(['action', 'effect', 'user_id', 'group_id'])
    .where('policy_id', '=', revision.id)
    .orderBy('position')
    .execute()
  return {
    version: Number(revision.version),
    grants: rows.map(({ action, effect, user_id, group_id }) => ({
      action,
      effect,
      subject: user_id ? { user_id } : { group_id: group_id! },
    })),
  }
}

export async function publishOrganizationPolicy(
  tx: Tx,
  ctx: Context,
  version: number,
  input: { grants: OrganizationGrant[] },
) {
  requireManager(ctx)
  const checked = organizationInput.safeParse(input)
  if (!checked.success) invalid('grants')
  await lockAccess(tx, ctx)
  const current = await revisions(tx, ctx).executeTakeFirst()
  checkVersion(current?.version ?? 1, version)
  const { grants } = checked.data
  const keys = grants.map(({ subject, action, effect }) =>
    [
      action,
      effect,
      'user_id' in subject ? 'u' + subject.user_id.toLowerCase() : 'g' + subject.group_id.toLowerCase(),
    ].join(':'),
  )
  await validateRules(tx, grants, keys, 'grants', true)
  const tenant_id = ctx.tenant_id
  const revision = await tx
    .insertInto('organization_policies')
    .values({ tenant_id, author_id: ctx.user_id, version: String(version + 1) })
    .returning(['id', 'version'])
    .executeTakeFirstOrThrow()
  if (grants.length)
    await tx
      .insertInto('organization_grants')
      .values(
        grants.map(({ subject, action, effect }, position) => ({
          tenant_id,
          action,
          effect,
          position,
          policy_id: revision.id,
          user_id: null,
          group_id: null,
          ...subject,
        })),
      )
      .execute()
  await accessEvent(tx, ctx, 'authority', revision, { version: version + 1, grants: grants.length })
  return getOrganizationPolicy(tx, ctx)
}
