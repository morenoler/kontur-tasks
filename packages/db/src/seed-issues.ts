import { randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import type { Db } from './index.js'
import type { Config } from '../../adapters/src/config.js'
import { smoke } from './seed.js'
import { seedProjects, smokeProjects } from './seed-projects.js'
import { asMember } from '../../domain/src/context.js'
import { createIssue } from '../../domain/src/issues.js'

/** Prepare an identically named issue in the second tenant. Do not rewind a counter. */
export async function seedIssues(db: Db, config: Config) {
  await seedProjects(db, config)
  await asMember(
    db,
    { tenant_id: smoke.south, user_id: smoke.owner, trace_id: randomUUID() },
    async (tx, ctx) => {
      await sql`select pg_advisory_xact_lock(47001,3)`.execute(tx)
      const prior = await tx
        .selectFrom('issue_keys')
        .select('id')
        .where('key', '=', 'SHOP-42')
        .executeTakeFirst()
      if (prior) return
      const bug = await tx
        .selectFrom('issue_types')
        .select('id')
        .where('code', '=', 'BUG')
        .executeTakeFirstOrThrow()
      const issue = await createIssue(tx, ctx, smokeProjects.south, {
        type_id: bug.id,
        summary: 'Заказ в магазине South',
        assignee_id: smoke.pavel,
      })
      if (issue.key !== 'SHOP-42') throw new Error('Unexpected South fixture sequence')
    },
  )
}
