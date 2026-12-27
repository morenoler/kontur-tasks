import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, test } from 'node:test'
import { temporaryDatabase } from '../fixtures/database.js'
import { withTenant, type Tx } from '../../packages/db/src/index.js'
import { seedSmoke, smoke } from '../../packages/db/src/seed.js'
import { seedProjects, smokeProjects } from '../../packages/db/src/seed-projects.js'
import { asMember, type Context } from '../../packages/domain/src/context.js'
import { createIssue, editIssue } from '../../packages/domain/src/issues.js'
import {
  addInvitedMember,
  createProject,
  getProject,
  replaceMembers,
} from '../../packages/domain/src/projects.js'
import {
  createComment,
  deleteComment,
  editComment,
  getComments,
  getDraft,
  getHistory,
  requireComment,
  saveDraft,
} from '../../packages/domain/src/comments.js'
import {
  listNotifications,
  notifyAssignment,
  notifyMentions,
  readNotification,
  requireNotification,
} from '../../packages/domain/src/notifications.js'

const { db, close, config } = await temporaryDatabase()
const N = smoke.north
const standard = smokeProjects.north
const secret = config.SESSION_SECRET
const { anna, ivan, elena } = smoke

before(async () => {
  await seedSmoke(db, config, randomUUID())
  await seedProjects(db, config)
})
after(close)

function run<T>(user_id: string, fn: (tx: Tx, ctx: Context) => Promise<T>, tenant_id: string = N) {
  return asMember(db, { tenant_id, user_id, trace_id: randomUUID() }, fn)
}

function issue(summary: string, projectId: string = standard, description?: string, assignee_id?: string) {
  return run(anna, (tx, ctx) =>
    createIssue(tx, ctx, projectId, {
      summary,
      description,
      assignee_id,
      type_id: smokeProjects.bug,
    }),
  )
}
function post(author: string, id: string, body: string, parent_id?: string) {
  return run(author, (tx, ctx) => createComment(tx, ctx, id, { body, parent_id, visibility: 'SHARED' }))
}
function mention(id: string) {
  return '@[Имя](user:' + id + ')'
}

test('W2-01 Q1-02 Markdown, same-issue root replies, moderation, versions and deletion tombstone', async () => {
  const first = await issue('Обсуждение')
  const other = await issue('Другой объект')
  const body = [
    'Нужна проверка',
    '- пункт',
    '[инструкция](https://example.test)',
    '| a | b |',
    '|---|---|',
    '| 1 | 2 |',
    '```ts',
    'const result = 1',
    '```',
  ].join('\n')
  const root = await post(ivan, first.id, body)
  assert.equal(root.author.id, ivan)
  assert.equal(root.version, 1)
  assert.equal(root.body, body)
  const reply = await post(anna, first.id, 'Принято', root.id)
  assert.equal(reply.parent_id, root.id)
  for (const [target, parent] of [
    [other.id, root.id],
    [first.id, reply.id],
  ] as const) {
    await assert.rejects(post(ivan, target, 'Ответ', parent), { code: 'VALIDATION_ERROR' })
  }
  await assert.rejects(post(elena, first.id, 'Reader cannot write'), { code: 'FORBIDDEN' })
  await assert.rejects(post(ivan, first.id, '🙂'.repeat(30_001)), { code: 'VALIDATION_ERROR' })
  await assert.rejects(post(ivan, first.id, ' \n '), { code: 'VALIDATION_ERROR' })
  await assert.rejects(
    run(ivan, (tx, ctx) => editComment(tx, ctx, reply.id, 'forbidden', 1)),
    { code: 'FORBIDDEN' },
  )
  await assert.rejects(
    run(ivan, (tx, ctx) => editComment(tx, ctx, root.id, 'missing')),
    { code: 'PRECONDITION_REQUIRED' },
  )
  const edited = await run(anna, (tx, ctx) => editComment(tx, ctx, root.id, 'Moderator', 1))
  assert.equal(edited.author.id, ivan)
  assert.equal(edited.version, 2)
  await assert.rejects(
    run(ivan, (tx, ctx) => editComment(tx, ctx, root.id, 'stale', 1)),
    { code: 'STALE_VERSION' },
  )
  await run(ivan, (tx, ctx) => deleteComment(tx, ctx, root.id, 2))
  const page = await run(ivan, (tx, ctx) => getComments(tx, ctx, secret, first.id, { limit: 1 }))
  assert.equal(page.data[0]?.body, '')
  assert.equal(page.data[0]?.version, 3)
  assert.ok(page.data[0]?.deleted_at)
  assert.ok(page.next_cursor)
  const cursor = page.next_cursor
  const rest = await run(ivan, (tx, ctx) => getComments(tx, ctx, secret, first.id, { limit: 1, cursor }))
  assert.deepEqual(rest.data, [reply])
  assert.equal(rest.has_more, false)
  await assert.rejects(
    run(ivan, (tx, ctx) => getComments(tx, ctx, secret, other.id, { limit: 1, cursor })),
    { code: 'CURSOR_INVALID' },
  )
  await assert.rejects(
    run(smoke.pavel, (tx, ctx) => requireComment(tx, ctx, root.id, false), smoke.south),
    { code: 'NOT_FOUND' },
  )
  await withTenant(db, N, async (tx) => {
    const row = await tx
      .selectFrom('issues')
      .select('version')
      .where('id', '=', first.id)
      .executeTakeFirstOrThrow()
    assert.equal(row.version, '1')
    const events = await tx
      .selectFrom('outbox_events')
      .selectAll()
      .where('aggregate_id', '=', root.id)
      .orderBy('aggregate_version')
      .execute()
    assert.deepEqual(
      events.map((e) => e.event_type),
      ['comment.created', 'comment.updated', 'comment.deleted'],
    )
    assert.equal(events[1]!.actor_id, anna)
    assert.equal(
      events.some((e) => 'body' in e.payload),
      false,
    )
    const raw = await tx
      .selectFrom('comments')
      .select('body')
      .where('id', '=', root.id)
      .executeTakeFirstOrThrow()
    assert.equal(raw.body, '')
  })
})

test('W2-01 AC-W2-01 private drafts and hidden internal discussions', async () => {
  const { id } = await issue('Черновики')
  const draft = (user: string) => run(user, (tx, ctx) => getDraft(tx, ctx, id))
  await run(ivan, (tx, ctx) => saveDraft(tx, ctx, id, 'Личное'))
  assert.deepEqual(await draft(ivan), { body: 'Личное' })
  assert.deepEqual(await draft(anna), { body: '' })
  await run(anna, (tx, ctx) => saveDraft(tx, ctx, id, 'Другой черновик'))
  await run(ivan, (tx, ctx) => saveDraft(tx, ctx, id, 'Изменено'))
  assert.deepEqual(await draft(ivan), { body: 'Изменено' })
  await run(ivan, (tx, ctx) => saveDraft(tx, ctx, id, ''))
  assert.deepEqual(await draft(ivan), { body: '' })
  assert.deepEqual(await draft(anna), { body: 'Другой черновик' })
  await assert.rejects(draft(smoke.owner), { code: 'NOT_FOUND' })
  await assert.rejects(
    run(anna, (tx, ctx) => createComment(tx, ctx, id, { body: 'Internal', visibility: 'INTERNAL' })),
    { code: 'FORBIDDEN' },
  )
  const privateRoot = await withTenant(db, N, async (tx) => {
    const base = { tenant_id: N, issue_id: id, author_id: anna, body: 'Hidden' }
    const root = await tx
      .insertInto('comments')
      .values({ ...base, visibility: 'INTERNAL' })
      .returning('id')
      .executeTakeFirstOrThrow()
    await tx
      .insertInto('comments')
      .values({ ...base, parent_id: root.id, visibility: 'SHARED' })
      .execute()
    return root.id
  })
  await assert.rejects(post(ivan, id, 'reply', privateRoot), { code: 'VALIDATION_ERROR' })
  await assert.rejects(
    run(anna, (tx, ctx) => requireComment(tx, ctx, privateRoot, false)),
    { code: 'NOT_FOUND' },
  )
  const list = await run(ivan, (tx, ctx) => getComments(tx, ctx, secret, id))
  assert.deepEqual(list, { data: [], has_more: false, next_cursor: null })
})

test('W2-02 AC-W2-01 one issue change per command, newest first, real author and permitted fields only', async () => {
  const record = await issue('До изменения')
  await run(ivan, (tx, ctx) => editIssue(tx, ctx, record.id, { summary: 'После', flagged: true }, 1))
  const changes = await run(anna, (tx, ctx) => getHistory(tx, ctx, secret, record.id, { limit: 1 }))
  assert.equal(changes.data[0]?.actor.id, ivan)
  assert.equal(changes.data[0]?.version, 2)
  assert.equal(changes.data[0]?.action, 'issue.updated')
  assert.deepEqual(changes.data[0]?.changes, {
    summary: { from: 'До изменения', to: 'После' },
    flagged: { from: false, to: true },
  })
  const created = await run(anna, (tx, ctx) =>
    getHistory(tx, ctx, secret, record.id, { limit: 1, cursor: changes.next_cursor! }),
  )
  assert.equal(created.data[0]?.version, 1)
  assert.equal(created.data[0]?.actor.id, anna)
  assert.equal(created.has_more, false)
  await withTenant(db, N, async (tx) => {
    const base = { tenant_id: N, issue_id: record.id, actor_id: anna }
    await tx
      .insertInto('issue_changes')
      .values([
        {
          ...base,
          issue_version: 3,
          kind: 'issue.updated',
          after_data: {
            internal_note: 'Hidden',
            parent_id: randomUUID(),
            security_level_id: randomUUID(),
            summary: 'Visible',
          },
        },
        { ...base, issue_version: 4, kind: 'comment.internal', after_data: { summary: 'Hidden' } },
      ])
      .execute()
  })
  const history = await run(ivan, (tx, ctx) => getHistory(tx, ctx, secret, record.id))
  assert.equal(history.data.length, 3)
  assert.deepEqual(history.data[0]?.changes, { summary: { from: null, to: 'Visible' } })
  await assert.rejects(
    run(smoke.owner, (tx, ctx) => getHistory(tx, ctx, secret, record.id)),
    { code: 'NOT_FOUND' },
  )
})

test('X1-07 AC-W2-01 assignment wins over mentions and one notification per event, recipient and channel', async () => {
  const body = [
    mention(ivan),
    mention(ivan),
    mention(anna),
    mention(elena),
    mention(smoke.owner),
    mention(smoke.pavel),
  ].join(' ')
  const record = await issue('Одно событие', standard, body, ivan)
  await run(anna, async (tx, ctx) => {
    const event = await tx
      .selectFrom('outbox_events')
      .select('id')
      .where('aggregate_id', '=', record.id)
      .where('event_type', '=', 'issue.created')
      .executeTakeFirstOrThrow()
    await notifyMentions(tx, ctx, record.id, event.id, body)
    await notifyAssignment(tx, ctx, record.id, event.id, ivan)
    const notices = await tx
      .selectFrom('notifications')
      .selectAll()
      .where('event_id', '=', event.id)
      .execute()
    assert.equal(notices.length, 2)
    assert.equal(notices.find((n) => n.user_id === ivan)?.kind, 'ASSIGNED')
    assert.equal(notices.find((n) => n.user_id === elena)?.kind, 'MENTIONED')
    assert.ok(notices.every((n) => n.version === '1' && n.channel === 'IN_APP'))
    const outbox = await tx
      .selectFrom('outbox_events')
      .select('id')
      .where('aggregate_type', '=', 'notification')
      .where(
        'aggregate_id',
        'in',
        notices.map((n) => n.id),
      )
      .execute()
    assert.equal(outbox.length, 2)
  })
  const list = (user: string) =>
    run(user, (tx, ctx) => listNotifications(tx, ctx, secret, { unread_only: true }))
  const item = (await list(ivan)).data.find((n) => n.issue.id === record.id)!
  assert.equal(item.actor.id, anna)
  assert.equal(item.kind, 'ASSIGNED')
  assert.equal(item.read, false)
  assert.ok(!(await list(smoke.owner)).data.some((n) => n.issue.id === record.id))
  await assert.rejects(
    run(elena, (tx, ctx) => readNotification(tx, ctx, item.id, true, 1)),
    { code: 'NOT_FOUND' },
  )
  await assert.rejects(
    run(ivan, (tx, ctx) => readNotification(tx, ctx, item.id, true)),
    { code: 'PRECONDITION_REQUIRED' },
  )
  const read = await run(ivan, (tx, ctx) => readNotification(tx, ctx, item.id, true, 1))
  assert.equal(read.version, 2)
  assert.equal(read.read, true)
  assert.ok(!(await list(ivan)).data.some((n) => n.id === item.id))
  await assert.rejects(
    run(ivan, (tx, ctx) => readNotification(tx, ctx, item.id, false, 1)),
    { code: 'STALE_VERSION' },
  )
  const unread = await run(ivan, (tx, ctx) => readNotification(tx, ctx, item.id, false, 2))
  assert.equal(unread.version, 3)
  assert.equal(unread.read, false)
})

test('W2-01 X1-07 stable mentions ignore code spans, revoked access, deleted comments and hidden recipients', async () => {
  const project = await run(anna, (tx, ctx) =>
    createProject(tx, ctx, { name: 'Discussion', key: 'TALK', kind: 'BUSINESS', template: 'STANDARD' }),
  )
  await withTenant(db, N, (tx) => addInvitedMember(tx, N, project.id, ivan, 'member'))
  const entry = await issue('Доступ с проверкой', project.id)
  const list = () => run(ivan, (tx, ctx) => listNotifications(tx, ctx, secret, {}))
  await post(
    anna,
    entry.id,
    ['`' + mention(ivan) + '`', '```', mention(ivan), '```', '\\' + mention(ivan)].join('\n'),
  )
  assert.ok(!(await list()).data.some((n) => n.issue.id === entry.id))
  const root = await post(anna, entry.id, mention(ivan) + ' ' + mention(smoke.owner))
  const first = (await list()).data.find((n) => n.issue.id === entry.id)!
  assert.equal(first.kind, 'MENTIONED')
  await run(anna, (tx, ctx) => deleteComment(tx, ctx, root.id, 1))
  assert.ok(!(await list()).data.some((n) => n.id === first.id))
  await post(anna, entry.id, mention(ivan))
  await post(anna, entry.id, mention(ivan))
  const page = await run(ivan, (tx, ctx) => listNotifications(tx, ctx, secret, { limit: 1 }))
  assert.ok(page.next_cursor)
  const next = await run(ivan, (tx, ctx) =>
    listNotifications(tx, ctx, secret, { limit: 1, cursor: page.next_cursor! }),
  )
  assert.notEqual(page.data[0]?.id, next.data[0]?.id)
  const team = await run(anna, (tx, ctx) => getProject(tx, ctx, project.id))
  await run(anna, (tx, ctx) =>
    replaceMembers(tx, ctx, project.id, team.version, {
      members: [{ user_id: anna, role: 'project_admin' }],
    }),
  )
  assert.ok(!(await list()).data.some((n) => n.issue.id === entry.id))
  await assert.rejects(
    run(ivan, (tx, ctx) => requireNotification(tx, ctx, page.data[0]!.id)),
    { code: 'NOT_FOUND' },
  )
  await assert.rejects(
    run(ivan, (tx, ctx) => getComments(tx, ctx, secret, entry.id)),
    { code: 'NOT_FOUND' },
  )
  await assert.rejects(
    run(ivan, (tx, ctx) => listNotifications(tx, ctx, secret, { limit: 1, cursor: page.next_cursor! })),
    { code: 'CURSOR_INVALID' },
  )
})

test('W2-01 guests can post shared comments only and only to their invited project', async () => {
  const user = randomUUID()
  await withTenant(db, N, async (tx) => {
    await tx
      .insertInto('users')
      .values({ id: user, email: 'guest@example.test', name: 'Guest', password_hash: 'disabled' })
      .execute()
    await tx.insertInto('memberships').values({ tenant_id: N, user_id: user, role: 'guest' }).execute()
    await addInvitedMember(tx, N, standard, user, 'guest')
  })
  const entry = await issue('Гость')
  const shared = await post(user, entry.id, 'Shared only')
  assert.equal(shared.visibility, 'SHARED')
  await assert.rejects(
    run(user, (tx, ctx) => createComment(tx, ctx, entry.id, { body: 'Internal', visibility: 'INTERNAL' })),
    { code: 'FORBIDDEN' },
  )
  const other = await run(anna, (tx, ctx) =>
    createProject(tx, ctx, { key: 'HIDE', name: 'Private', kind: 'SOFTWARE', template: 'STANDARD' }),
  )
  const hidden = await issue('Закрытая задача', other.id)
  await assert.rejects(post(user, hidden.id, 'Blocked'), { code: 'NOT_FOUND' })
})
