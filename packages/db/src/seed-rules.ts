import { sql } from 'kysely'
import type { Tx } from './index.js'
import type { Context } from '../../domain/src/context.js'
import { getPolicy, publishPolicy } from '../../domain/src/policy.js'
import { smoke } from './seed.js'
import { smokeProjects } from './seed-projects.js'
import type {} from './rules-schema.js'

// Extend the local Q2 fixture exactly once. Repeating the seed must not
// undo an operator's later revocation, project handoff or change of actor.
export async function seedAutomation(tx: Tx, ctx: Context) {
  const found = await sql<{
    ready: boolean
  }>`select to_regclass('public.rule_agents') is not null as ready`.execute(tx)
  if (!found.rows[0]?.ready) return
  const tenant_id = smoke.north,
    project_id = smokeProjects.north,
    user_id = smoke.automation
  if (await tx.selectFrom('rule_agents').select('id').where('project_id', '=', project_id).executeTakeFirst())
    return
  const policy = await getPolicy(tx, ctx, project_id)
  if (policy.version !== 1) return
  const existing = await tx
    .selectFrom('project_members')
    .select('id')
    .where('project_id', '=', project_id)
    .where('user_id', '=', user_id)
    .executeTakeFirst()
  if (existing) return
  const subject = { user_id }
  await tx.insertInto('rule_agents').values({ tenant_id, project_id, user_id }).execute()
  await publishPolicy(tx, ctx, project_id, 1, {
    bindings: [{ role: 'viewer', subject }],
    grants: [
      { action: 'issue.edit', effect: 'ALLOW', subject },
      { action: 'issue.assign', effect: 'ALLOW', subject },
      { action: 'comment.shared', effect: 'ALLOW', subject },
      { action: 'issue.watch', effect: 'DENY', subject },
    ],
  })
}
