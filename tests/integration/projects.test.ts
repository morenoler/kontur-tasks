import type {} from '../../packages/db/src/m1-schema.js'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, test } from 'node:test'
import type { MembershipRole, Tx } from '../../packages/db/src/index.js'
import { getMembership, withTenant } from '../../packages/db/src/index.js'
import { seedSmoke, smoke } from '../../packages/db/src/seed.js'
import { seedProjects, smokeProjects } from '../../packages/db/src/seed-projects.js'
import { asMember, type Context } from '../../packages/domain/src/context.js'
import { runCommand } from '../../packages/domain/src/commands.js'
import {
  addInvitedMember,
  createProject,
  editProject,
  ensureCompatibleRole,
  getProject,
  listProjects,
  projectUsers,
  replaceMembers,
  type ProjectCreation,
} from '../../packages/domain/src/projects.js'
import {
  canAssign,
  catalogVisible,
  effectivePermissions,
  issueVisible,
  projectVisible,
  requireIssue,
  requireProject,
} from '../../packages/domain/src/permissions.js'
import { temporaryDatabase } from '../fixtures/database.js'

const { db, close, config } = await temporaryDatabase()
const N = smoke.north
const north = smokeProjects.north
const secret = config.SESSION_SECRET

before(async () => {
  await seedSmoke(db, config, randomUUID())
  await seedProjects(db, config)
})
after(close)

function run<T>(user_id: string, fn: (tx: Tx, ctx: Context) => Promise<T>, tenant_id: string = N) {
  return asMember(db, { tenant_id, user_id, trace_id: randomUUID() }, fn)
}

function input(key: string, title = key): ProjectCreation {
  return { key, name: title, kind: 'SOFTWARE', template: 'STANDARD' }
}

async function makeAccount(role: MembershipRole) {
  return withTenant(db, N, async (tx) => {
    const user_id = randomUUID()
    await tx
      .insertInto('users')
      .values({ id: user_id, email: user_id + '@example.test', name: 'Test', password_hash: 'disabled' })
      .execute()
    await tx.insertInto('memberships').values({ tenant_id: N, user_id, role }).execute()
    return user_id
  })
}

test('Q2-01 B2-06 local project fixtures reserve 1..41 in both organizations without granting the North owner', async () => {
  await seedProjects(db, config)
  await assert.rejects(
    seedProjects(db, { ...config, NODE_ENV: 'production', local: false }),
    /isolated local/,
  )
  const project = await run(smoke.anna, (tx, ctx) => getProject(tx, ctx, north))
  assert.equal(project.key, 'SHOP')
  assert.equal(project.version, 1)
  assert.equal(project.types.find((t) => t.code === 'BUG')?.id, smokeProjects.bug)
  assert.equal(project.resolutions.find((t) => t.code === 'FIXED')?.id, smokeProjects.fixed)
  assert.deepEqual(
    project.types.map((t) => [t.code, t.level]),
    [
      ['BUG', 0],
      ['TASK', 0],
      ['STORY', 0],
      ['SUBTASK', -1],
      ['EPIC', 1],
    ],
  )
  assert.equal(project.members.find((m) => m.id === smoke.ivan)?.assignable, true)
  assert.equal(project.members.find((m) => m.id === smoke.elena)?.assignable, false)
  assert.equal(
    project.members.find((m) => m.id === smoke.owner),
    undefined,
  )
  await assert.rejects(
    run(smoke.owner, (tx, ctx) => getProject(tx, ctx, north)),
    { code: 'NOT_FOUND' },
  )
  const south = await run(smoke.pavel, (tx, ctx) => getProject(tx, ctx, smokeProjects.south), smoke.south)
  assert.equal(south.key, 'SHOP')
  assert.notEqual(south.id, north)
  await assert.rejects(
    run(smoke.pavel, (tx, ctx) => getProject(tx, ctx, north), smoke.south),
    { code: 'NOT_FOUND' },
  )
  for (const [tenantId, projectId] of [
    [N, north],
    [smoke.south, smokeProjects.south],
  ] as const) {
    await withTenant(db, tenantId, async (tx) => {
      const row = await tx
        .selectFrom('projects')
        .select('next_number')
        .where('id', '=', projectId)
        .executeTakeFirstOrThrow()
      assert.equal(row.next_number, '42')
      const keys = await tx.selectFrom('issue_keys').select('key').where('is_current', '=', false).execute()
      assert.deepEqual(
        keys.map((k) => k.key).sort(),
        Array.from({ length: 41 }, (_, i) => 'SHOP-' + (i + 1)).sort(),
      )
    })
  }
})

test('B2-01 AC-B2-01 concurrent project creation leaves one project, scheme, board and assignment', async () => {
  const create = () => run(smoke.anna, (tx, ctx) => createProject(tx, ctx, input('RACE')))
  const both = await Promise.allSettled([create(), create()])
  assert.equal(both.filter((row) => row.status === 'fulfilled').length, 1)
  const failure = both.find((row) => row.status === 'rejected')
  assert.equal(failure?.reason.code, 'PROJECT_KEY_TAKEN')
  assert.equal(failure?.reason.status, 409)
  const winner = both.find((row) => row.status === 'fulfilled')!.value
  assert.deepEqual(
    winner.members.map((m) => m.role),
    ['project_admin'],
  )
  assert.deepEqual(winner.settings.tabs, ['board', 'issues'])
  assert.equal(winner.types.length, 5)
  await withTenant(db, N, async (tx) => {
    for (const table of ['projects', 'schemes', 'scheme_versions', 'boards'] as const) {
      assert.equal((await tx.selectFrom(table).select('id').execute()).length, 2)
    }
    const columns = await tx
      .selectFrom('board_columns as c')
      .innerJoin('board_column_statuses as m', 'm.column_id', 'c.id')
      .innerJoin('statuses as s', 's.id', 'm.status_id')
      .select(['c.name', 'c.name_en', 's.category'])
      .where('c.board_id', '=', winner.board_id)
      .orderBy('s.position')
      .execute()
    assert.deepEqual(
      columns.map((c) => c.name),
      ['К выполнению', 'В работе', 'В работе', 'Готово'],
    )
    assert.deepEqual(
      columns.map((c) => c.name_en),
      ['To do', 'In progress', 'In progress', 'Done'],
    )
    assert.deepEqual(
      columns.map((c) => c.category),
      ['TODO', 'IN_PROGRESS', 'IN_PROGRESS', 'DONE'],
    )
  })
  await assert.rejects(
    run(smoke.ivan, (tx, ctx) => createProject(tx, ctx, input('NONE'))),
    { code: 'FORBIDDEN' },
  )
  for (const bad of [
    input('lower'),
    input('A'),
    input('123'),
    input('ELEVENLETTERS'),
    input('T1', ' '),
    input('T2', 'А'.repeat(121)),
  ]) {
    await assert.rejects(
      run(smoke.anna, (tx, ctx) => createProject(tx, ctx, bad)),
      { code: 'VALIDATION_ERROR' },
    )
  }
})

test('B3-01 B3-02 STANDARD installs exactly six arcs and requires a resolution when closing', async () => {
  const links = await withTenant(db, N, (tx) =>
    tx.selectFrom('transitions').selectAll().orderBy('position').execute(),
  )
  assert.deepEqual(
    links.map((l) => l.code),
    ['TODO_DOING', 'DOING_TODO', 'DOING_REVIEW', 'REVIEW_DOING', 'REVIEW_DONE', 'DONE_TODO'],
  )
  assert.equal(links[4]?.id, smokeProjects.close)
  assert.deepEqual(links[4]?.form, { resolution_id: { required: true } })
  assert.equal(
    links.every((row) => row.name.length && row.name_en.length),
    true,
  )
})

test('B2-06 A3-02 A3-04 project commands replay safely, paginate with UUID ties and reject stale edits', async () => {
  const payload = input('GAMMA', 'Same')
  const create = () =>
    run(smoke.anna, (tx, ctx) =>
      runCommand(
        tx,
        {
          tenant_id: N,
          subject_id: ctx.user_id,
          method: 'POST',
          path: '/projects',
          key: 'new-project',
          body: payload,
          access_revision: ctx.access_revision,
        },
        async () => ({ status: 201, body: await createProject(tx, ctx, payload) }),
      ),
    )
  const saved = await create()
  assert.deepEqual(await create(), saved)
  const id = saved.body!.id
  await run(smoke.anna, (tx, ctx) => createProject(tx, ctx, input('DELTA', 'Same')))
  await withTenant(db, N, (tx) =>
    tx.insertInto('favorites').values({ tenant_id: N, user_id: smoke.anna, project_id: id }).execute(),
  )
  await run(smoke.anna, async (tx, ctx) => {
    const seen: string[] = []
    let cursor: string | undefined
    do {
      const page = await listProjects(tx, ctx, secret, { limit: 1, cursor })
      assert.equal(page.data.length, 1)
      if (page.data[0]?.id === id) assert.equal(page.data[0].favorite, true)
      seen.push(page.data[0]!.id)
      cursor = page.next_cursor ?? undefined
    } while (cursor)
    assert.equal(new Set(seen).size, seen.length)
    assert.ok(seen.includes(id))
  })
  const changed = await run(smoke.anna, (tx, ctx) => editProject(tx, ctx, id, 1, { name: 'Updated' }))
  assert.equal(changed.version, 2)
  assert.equal(changed.name, 'Updated')
  await assert.rejects(
    run(smoke.anna, (tx, ctx) => editProject(tx, ctx, id, 1, { name: 'Stale' })),
    { code: 'STALE_VERSION' },
  )
  const invalidPatch = { name: 'Updated', key: 'RENAME' }
  await assert.rejects(
    run(smoke.anna, (tx, ctx) => editProject(tx, ctx, id, 2, invalidPatch)),
    { code: 'VALIDATION_ERROR' },
  )
  await withTenant(db, N, (tx) =>
    tx.updateTable('projects').set({ archived_at: new Date() }).where('id', '=', id).execute(),
  )
  await run(smoke.anna, async (tx, ctx) => {
    assert.deepEqual((await getProject(tx, ctx, id)).permissions, ['project.view'])
    assert.equal(
      (await listProjects(tx, ctx, secret, {})).data.some((p) => p.id === id),
      false,
    )
  })
  await assert.rejects(
    run(smoke.anna, (tx, ctx) => editProject(tx, ctx, id, 2, { name: 'Closed' })),
    { code: 'CONFLICT' },
  )
  await assert.rejects(
    run(smoke.anna, (tx, ctx) => createProject(tx, ctx, payload)),
    { code: 'PROJECT_KEY_TAKEN' },
  )
})

test('B1-03 AC-B1-01 active role grants, assignment rights and hidden tenant or project return 404', async () => {
  const issueId = await run(smoke.anna, async (tx, ctx) => {
    const p = await getProject(tx, ctx, north)
    const binding = await tx
      .selectFrom('scheme_bindings')
      .select('workflow_version_id')
      .where('project_id', '=', north)
      .where('type_id', '=', smokeProjects.bug)
      .executeTakeFirstOrThrow()
    const issue = await tx
      .insertInto('issues')
      .values({
        tenant_id: N,
        project_id: north,
        key: 'SHOP-42',
        summary: 'Чек приходит дважды',
        type_id: smokeProjects.bug,
        status_id: p.statuses.find((s) => s.code === 'TODO')!.id,
        priority_id: p.priorities.find((s) => s.code === 'NORMAL')!.id,
        creator_id: smoke.anna,
        reporter_id: smoke.anna,
        assignee_id: smoke.ivan,
        workflow_version_id: binding.workflow_version_id,
        due_date: '2027-01-15',
      })
      .returning('id')
      .executeTakeFirstOrThrow()
    await tx.insertInto('issue_keys').values({ tenant_id: N, key: 'SHOP-42', issue_id: issue.id }).execute()
    await tx.updateTable('projects').set({ next_number: 43 }).where('id', '=', north).execute()
    return issue.id
  })
  await run(smoke.elena, async (tx, ctx) => {
    const grant = await requireIssue(tx, ctx, issueId)
    assert.deepEqual(grant.permissions, ['project.view', 'issue.watch'])
    await assert.rejects(requireIssue(tx, ctx, issueId, 'issue.edit'), { code: 'FORBIDDEN', status: 403 })
    await assert.rejects(effectivePermissions(tx, ctx, { project_id: north, user_id: smoke.ivan }), {
      code: 'FORBIDDEN',
    })
  })
  await run(smoke.anna, async (tx, ctx) => {
    assert.equal(await canAssign(tx, ctx, north, smoke.ivan), true)
    assert.equal(await canAssign(tx, ctx, north, smoke.elena), false)
    const granted = await effectivePermissions(tx, ctx, {
      project_id: north,
      issue_id: issueId,
      user_id: smoke.ivan,
    })
    for (const action of ['issue.assign', 'issue.assignable', 'issue.resolve', 'issue.close']) {
      assert.ok(granted.permissions.includes(action))
    }
    assert.deepEqual(await effectivePermissions(tx, ctx, { project_id: north, user_id: smoke.owner }), {
      permissions: [],
    })
  })
  await assert.rejects(
    run(smoke.owner, (tx, ctx) => requireIssue(tx, ctx, issueId)),
    { code: 'NOT_FOUND', status: 404 },
  )
  await assert.rejects(
    run(smoke.pavel, (tx, ctx) => requireIssue(tx, ctx, issueId), smoke.south),
    { code: 'NOT_FOUND', status: 404 },
  )
  await seedProjects(db, config)
  const counter = await withTenant(db, N, (tx) =>
    tx.selectFrom('projects').select('next_number').where('id', '=', north).executeTakeFirstOrThrow(),
  )
  assert.equal(counter.next_number, '43')
})

test('B1-03 project transfer is atomic, preview has no effect, former administrator receives no private details', async () => {
  const { id } = await run(smoke.anna, (tx, ctx) => createProject(tx, ctx, input('HAND')))
  const before = await getMembership(db, N, smoke.anna)
  const team = [{ user_id: smoke.ivan, role: 'project_admin' }] as const
  const transfer = (preview = false) =>
    run(smoke.anna, (tx, ctx) => replaceMembers(tx, ctx, id, 1, { members: [...team], preview }))
  const preview = await transfer(true)
  assert.ok('removed' in preview)
  assert.deepEqual(
    preview.removed.map((row) => row.id),
    [smoke.anna],
  )
  assert.deepEqual(await getMembership(db, N, smoke.anna), before)
  await assert.rejects(
    run(smoke.anna, (tx, ctx) =>
      replaceMembers(tx, ctx, id, 1, {
        members: [{ user_id: smoke.anna, role: 'viewer' }],
      }),
    ),
    { code: 'CONFLICT' },
  )
  await assert.rejects(
    run(smoke.anna, (tx, ctx) =>
      replaceMembers(tx, ctx, id, 1, {
        members: [...team, ...team],
      }),
    ),
    { code: 'VALIDATION_ERROR' },
  )
  assert.deepEqual(await transfer(), { removed: [], access_lost: true })
  await assert.rejects(
    run(smoke.anna, (tx, ctx) => getProject(tx, ctx, id)),
    { code: 'NOT_FOUND' },
  )
  const next = await run(smoke.ivan, (tx, ctx) => getProject(tx, ctx, id))
  assert.equal(next.version, 2)
  assert.deepEqual(
    next.members.map((row) => row.id),
    [smoke.ivan],
  )
  assert.notEqual((await getMembership(db, N, smoke.anna))!.access_revision, before!.access_revision)
  await withTenant(db, N, async (tx) => {
    const log = await tx.selectFrom('audit_log').select('action').where('target_id', '=', id).execute()
    assert.deepEqual(log.map((r) => r.action).sort(), ['project.created', 'project.members.updated'])
    const events = await tx
      .selectFrom('outbox_events')
      .select('aggregate_version')
      .where('aggregate_id', '=', id)
      .orderBy('aggregate_version')
      .execute()
    assert.deepEqual(
      events.map((r) => r.aggregate_version),
      ['1', '2'],
    )
  })
})

test('B1-03 guest and customer restrictions, atomic invitation, role compatibility and disabled identities', async () => {
  const guest = await makeAccount('guest')
  const customer = await makeAccount('customer')
  const first = await run(smoke.anna, (tx, ctx) => createProject(tx, ctx, input('GUEST')))
  const second = await run(smoke.anna, (tx, ctx) => createProject(tx, ctx, input('OTHER')))
  const accept = (projectId: string) =>
    withTenant(db, N, (tx) => addInvitedMember(tx, N, projectId, guest, 'guest'))
  await accept(first.id)
  await accept(first.id)
  await assert.rejects(accept(second.id), { code: 'CONFLICT' })
  await assert.rejects(
    withTenant(db, N, (tx) => ensureCompatibleRole(tx, N, guest, 'member')),
    { code: 'CONFLICT' },
  )
  await assert.rejects(
    withTenant(db, N, (tx) => ensureCompatibleRole(tx, N, smoke.ivan, 'guest')),
    { code: 'CONFLICT' },
  )
  await assert.rejects(
    withTenant(db, N, (tx) => addInvitedMember(tx, N, second.id, customer, 'member')),
    { code: 'VALIDATION_ERROR' },
  )
  const result = await run(guest, async (tx, ctx) => {
    const grant = await requireProject(tx, ctx, first.id)
    assert.deepEqual(grant.permissions, ['project.view', 'comment.shared'])
    assert.equal(grant.version, '2')
    assert.deepEqual(
      (await projectUsers(tx, ctx, first.id)).map((user) => user.id),
      [guest],
    )
    assert.equal((await listProjects(tx, ctx, secret, {})).data.length, 1)
    await assert.rejects(requireProject(tx, ctx, second.id), { code: 'NOT_FOUND' })
    return ctx
  })
  await db.updateTable('users').set({ state: 'DISABLED' }).where('id', '=', guest).execute()
  await withTenant(db, N, async (tx) => {
    assert.deepEqual(
      await tx.selectFrom('projects as p').select('p.id').where(projectVisible(result)).execute(),
      [],
    )
    await assert.rejects(requireProject(tx, result, first.id), { code: 'NOT_FOUND' })
  })
  await run(customer, async (tx, ctx) => {
    assert.deepEqual((await listProjects(tx, ctx, secret, {})).data, [])
    await assert.rejects(requireProject(tx, ctx, first.id), { code: 'NOT_FOUND' })
  })
})

test('B1-03 visible search dictionaries require an active project, status mapping and type binding', async () => {
  await run(smoke.anna, async (tx, ctx) => {
    await tx
      .insertInto('issue_types')
      .values({
        tenant_id: N,
        level: 0,
        code: 'UNASSIGNED',
        name: 'Скрытый',
        name_en: 'Hidden',
        position: 50,
      })
      .execute()
    await tx
      .insertInto('statuses')
      .values({
        tenant_id: N,
        category: 'TODO',
        code: 'UNMAPPED',
        name: 'Скрытый',
        name_en: 'Hidden',
        position: 50,
      })
      .execute()
    const types = await tx
      .selectFrom('issue_types as c')
      .select('c.code')
      .where(catalogVisible(ctx, 'type'))
      .execute()
    assert.equal(types.length, 5)
    assert.equal(
      types.some((t) => t.code === 'UNASSIGNED'),
      false,
    )
    const statuses = await tx
      .selectFrom('statuses as visible')
      .select('visible.code')
      .where(catalogVisible(ctx, 'status', 'visible'))
      .execute()
    assert.equal(statuses.length, 4)
    assert.equal(
      statuses.some((t) => t.code === 'UNMAPPED'),
      false,
    )
    const priorities = await tx
      .selectFrom('priorities as c')
      .select('c.id')
      .where(catalogVisible(ctx, 'priority'))
      .execute()
    assert.equal(priorities.length, 4)
  })
  await run(smoke.owner, async (tx, ctx) => {
    const entries = await tx
      .selectFrom('resolutions as c')
      .select('c.id')
      .where(catalogVisible(ctx, 'resolution'))
      .execute()
    assert.deepEqual(entries, [])
  })
})

test('B1-03 W1-04 parent and subtask disappear from the common issue query when access is revoked', async () => {
  const reader = await makeAccount('member')
  const project = await run(smoke.anna, (tx, ctx) => createProject(tx, ctx, input('TREE')))
  await withTenant(db, N, (tx) => addInvitedMember(tx, N, project.id, reader, 'viewer'))
  const parentId = await withTenant(db, N, async (tx) => {
    const binding = await tx
      .selectFrom('scheme_bindings')
      .select('workflow_version_id')
      .where('project_id', '=', project.id)
      .executeTakeFirstOrThrow()
    let parent_id: string | null = null
    const base = {
      tenant_id: N,
      project_id: project.id,
      creator_id: smoke.anna,
      reporter_id: smoke.anna,
      status_id: project.statuses[0]!.id,
      priority_id: project.priorities[0]!.id,
      workflow_version_id: binding.workflow_version_id,
    }
    for (const code of ['TASK', 'SUBTASK']) {
      const key: string = parent_id ? 'TREE-2' : 'TREE-1'
      const type_id = project.types.find((t) => t.code === code)!.id
      const issue: { id: string } = await tx
        .insertInto('issues')
        .values({ ...base, key, type_id, summary: code, parent_id })
        .returning('id')
        .executeTakeFirstOrThrow()
      await tx.insertInto('issue_keys').values({ tenant_id: N, key, issue_id: issue.id }).execute()
      if (!parent_id) parent_id = issue.id
    }
    await tx.updateTable('projects').set({ next_number: 3 }).where('id', '=', project.id).execute()
    return parent_id!
  })
  const accessible = (tx: Tx, ctx: Context) =>
    tx
      .selectFrom('issues as i')
      .select('i.key')
      .where('i.project_id', '=', project.id)
      .where(issueVisible(ctx))
      .orderBy('i.key')
      .execute()
  const ctx = await run(reader, async (tx, ctx) => {
    assert.deepEqual(
      (await accessible(tx, ctx)).map((row) => row.key),
      ['TREE-1', 'TREE-2'],
    )
    return ctx
  })
  await withTenant(db, N, async (tx) => {
    await tx.updateTable('issues').set({ deleted_at: new Date() }).where('id', '=', parentId).execute()
    assert.deepEqual(await accessible(tx, ctx), [])
    await tx.updateTable('issues').set({ deleted_at: null }).where('id', '=', parentId).execute()
  })
  await run(smoke.anna, (tx, actor) =>
    replaceMembers(tx, actor, project.id, 2, {
      members: [{ user_id: smoke.anna, role: 'project_admin' }],
    }),
  )
  assert.deepEqual(await withTenant(db, N, (tx) => accessible(tx, ctx)), [])
})
