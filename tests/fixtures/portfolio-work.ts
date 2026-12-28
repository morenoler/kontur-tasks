import type { TestContext } from 'node:test'
import { readFileSync } from 'node:fs'
import { sql } from 'kysely'
import type { Team } from '../../packages/contracts/src/goals.js'
import type { IssueDetail } from '../../packages/contracts/src/types.js'
import type { WorkFile, WorkImport } from '../../packages/contracts/src/portfolio-work.js'
import type { BatchPage } from '../../packages/contracts/src/batches.js'
import { withTenant } from '../../packages/db/src/index.js'
import { smokeProjects } from '../../packages/db/src/seed-projects.js'
import { smoke } from './api.js'
import { batchFixture } from './batches.js'
import { grantPlan, planGrant } from './portfolio.js'
import { post, call } from './service-wire.js'

export const review = '/portfolio/imports/preview'
export const inspect = '/portfolio/imports/inspect'
export const sourceFile = (key: string) =>
  readFileSync('tests/fixtures/imports/portfolio-' + key + '.json', 'utf8')
export async function workFixture(t: TestContext) {
  const f = await batchFixture(t)
  const { info, anna, board, make, epic } = f
  const first = await call<Team>(anna, '/teams', post({ name: 'Логистика', board_id: board }), 201)
  const second = await call<Team>(
    anna,
    '/teams',
    post({ name: 'Платежи', board_id: await make({ name: 'Расчёты' }) }),
    201,
  )
  await grantPlan(anna, [planGrant(smoke.anna)])
  const base = { origin: 'store', project_id: info.id }
  const jira: WorkFile = { ...base, source: 'JIRA', file: sourceFile('jira') }
  const azure: WorkFile = { ...base, source: 'AZURE_DEVOPS', file: sourceFile('azure') }
  const status = (code: string) => info.statuses.find((s) => s.code === code)!.id
  const common = { type_id: epic, update_existing: false }
  const input: WorkImport = {
    ...jira,
    ...common,
    teams: [
      { external: 'Delivery', target_id: first.id },
      { external: 'Payments', target_id: second.id },
    ],
    statuses: [
      { external: 'Active', target_id: status('DOING') },
      { external: 'Closed', target_id: status('DONE'), resolution_id: smokeProjects.fixed },
    ],
  }
  const other: WorkImport = {
    ...azure,
    ...common,
    teams: [{ external: 'Shop\\Map', target_id: second.id }],
    statuses: [{ external: 'New', target_id: status('TODO') }],
  }
  const plan = (params: WorkImport = input) => f.plan(params, anna, review)
  const issue = (id: string) => call<IssueDetail>(anna, '/issues/' + id)
  const execute = async (batch: BatchPage) => {
    await f.execute(batch)
    for (let i = 0; i < batch.pending; i++) await f.tick()
    return f.get(batch)
  }
  const counts = async (tenant: string = smoke.north) =>
    withTenant(f.db, tenant, async (tx) => {
      const result = await sql<{ issues: number; mappings: number; work: number; number: string }>`select
      (select count(*)::int from public.issues) issues,
      (select count(*)::int from public.import_mappings) mappings,
      (select count(*)::int from public.portfolio_work) work,
      (select next_number::text from public.projects where id=${info.id}::uuid) number`.execute(tx)
      return result.rows[0]!
    })
  return {
    ...f,
    first,
    second,
    status,
    jira,
    azure,
    input,
    other,
    preview: plan,
    issue,
    apply: execute,
    counts,
  }
}
