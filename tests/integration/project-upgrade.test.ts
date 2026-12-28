import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { sql } from 'kysely'
import { withTenant, type Tx } from '../../packages/db/src/index.js'
import { seedSmoke, smoke } from '../../packages/db/src/seed.js'
import { getBoard } from '../../packages/domain/src/boards.js'
import { asMember } from '../../packages/domain/src/context.js'
import { temporaryDatabase } from '../fixtures/database.js'
import { installThrough } from '../fixtures/upgrade.js'

// Use only columns present in 014. Current project provisioning requires the new schema.
async function insertLegacyProject(tx: Tx, tenant: string, actor: string, viewer: string, filtered: boolean) {
  const scheme = randomUUID(),
    version = randomUUID(),
    project = randomUUID(),
    board = randomUUID(),
    column = randomUUID(),
    issue = randomUUID(),
    filter = filtered ? randomUUID() : null,
    status = randomUUID(),
    type = randomUUID(),
    priority = randomUUID(),
    workflow = randomUUID(),
    revision = randomUUID()
  const summary = filtered ? 'Заказ на север' : 'Заказ на юг'
  await sql`insert into schemes(id,tenant_id,name) values(${scheme},${tenant},'Standard')`.execute(tx)
  await sql`insert into scheme_versions(id,tenant_id,scheme_id,state)
    values(${version},${tenant},${scheme},'PUBLISHED')`.execute(tx)
  await sql`insert into projects(id,tenant_id,scheme_id,key,name,kind,next_number)
    values(${project},${tenant},${scheme},'SHOP','Shop','SOFTWARE',43)`.execute(tx)
  await sql`insert into project_members(tenant_id,project_id,user_id,role)
    values(${tenant},${project},${actor},'project_admin'),(${tenant},${project},${viewer},'viewer')`.execute(
    tx,
  )
  await sql`insert into issue_types(id,tenant_id,level,code,name,name_en,position)
    values(${type},${tenant},0,'TASK','Задача','Task',1)`.execute(tx)
  await sql`insert into priorities(id,tenant_id,code,name,name_en,position)
    values(${priority},${tenant},'MEDIUM','Средний','Medium',1)`.execute(tx)
  await sql`insert into statuses(id,tenant_id,code,name,name_en,position,category)
    values(${status},${tenant},'TODO','Очередь','To do',1,'TODO')`.execute(tx)
  await sql`insert into workflows(id,tenant_id,code,name,name_en)
    values(${workflow},${tenant},'STANDARD','Стандарт','Standard')`.execute(tx)
  await sql`insert into workflow_versions(id,tenant_id,workflow_id,initial_status_id,state)
    values(${revision},${tenant},${workflow},${status},'PUBLISHED')`.execute(tx)
  await sql`insert into scheme_bindings(tenant_id,project_id,type_id,scheme_version_id,workflow_version_id)
    values(${tenant},${project},${type},${version},${revision})`.execute(tx)
  await sql`insert into issues(id,tenant_id,project_id,key,summary,type_id,status_id,priority_id,
    creator_id,reporter_id,workflow_version_id,version)
    values(${issue},${tenant},${project},'SHOP-42',${summary},${type},${status},${priority},
      ${actor},${actor},${revision},7)`.execute(tx)
  await sql`insert into issue_keys(tenant_id,key,issue_id,is_current)
    values(${tenant},'SHOP-42',${issue},true)`.execute(tx)
  if (filter)
    await sql`insert into filters(id,tenant_id,owner_id,name,jql,columns)
    values(${filter},${tenant},${actor},'Магазин','project = SHOP',array['key','summary'])`.execute(tx)
  await sql`insert into boards(id,tenant_id,project_id,name,filter_id)
    values(${board},${tenant},${project},'Работа',${filter})`.execute(tx)
  await sql`insert into board_columns(id,tenant_id,board_id,name,name_en,position)
    values(${column},${tenant},${board},'Очередь','To do',1)`.execute(tx)
  await sql`insert into board_column_statuses(tenant_id,board_id,column_id,status_id)
    values(${tenant},${board},${column},${status})`.execute(tx)
  return { tenant, actor, viewer, project, filter, board, column, issue, summary }
}

test('Q1-07 P1-01: upgrade 014 with same-key issues, direct roles, project and filtered boards', async (t) => {
  const env = await temporaryDatabase(false)
  t.after(env.close)
  await installThrough(env, '014_rate_limits.sql')
  await seedSmoke(env.db, env.config, randomBytes(24).toString('base64url'))
  const north = await withTenant(env.db, smoke.north, (tx) =>
    insertLegacyProject(tx, smoke.north, smoke.anna, smoke.ivan, true),
  )
  const south = await withTenant(env.db, smoke.south, (tx) =>
    insertLegacyProject(tx, smoke.south, smoke.owner, smoke.pavel, false),
  )
  const applied = await env.upgrade()
  assert.equal(applied[0], '015_access.sql')
  assert.ok(applied.includes('043_report_jobs.sql'))
  assert.deepEqual(await env.upgrade(), [])
  for (const old of [north, south]) {
    const ctx = { tenant_id: old.tenant, user_id: old.actor, trace_id: randomUUID() }
    await asMember(env.db, ctx, async (tx, member) => {
      const boards = await tx
        .selectFrom('boards')
        .select(['id', 'is_primary', 'home_project_id', 'project_id', 'filter_id'])
        .execute()
      assert.deepEqual(boards, [
        {
          id: old.board,
          is_primary: true,
          home_project_id: old.project,
          project_id: old.filter ? null : old.project,
          filter_id: old.filter,
        },
      ])
      const roles =
        await sql`select user_id,role from project_access where project_id=${old.project} order by role`.execute(
          tx,
        )
      assert.deepEqual(roles.rows, [
        { user_id: old.actor, role: 'project_admin' },
        { user_id: old.viewer, role: 'viewer' },
      ])
      const project = await tx.selectFrom('projects').select('next_number').executeTakeFirstOrThrow()
      assert.equal(Number(project.next_number), 43)
      const board = await getBoard(tx, member, env.config.SESSION_SECRET, old.board)
      assert.equal(board.columns.length, 1)
      const [column] = board.columns
      assert.equal(column?.id, old.column)
      assert.equal(column?.count, 1)
      assert.deepEqual(
        column?.data.map((i) => [i.id, i.key, i.summary, Number(i.version)]),
        [[old.issue, 'SHOP-42', old.summary, 7]],
      )
    })
    // A private source must stay private. A project source remains available to the viewer.
    const viewed = asMember(env.db, { ...ctx, user_id: old.viewer }, (tx, member) =>
      getBoard(tx, member, env.config.SESSION_SECRET, old.board),
    )
    if (old.filter) await assert.rejects(viewed, { code: 'NOT_FOUND' })
    else assert.equal((await viewed).columns[0]?.data[0]?.id, old.issue)
  }
})
