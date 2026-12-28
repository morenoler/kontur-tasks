import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { serviceFixture } from '../fixtures/service.js'
import { smoke } from '../fixtures/api.js'
import { call, post, patch, put } from '../fixtures/service-wire.js'
import type { PortalRequest } from '../../packages/contracts/src/service.js'
import type {
  ArticleReading,
  ArticleSuggestion,
  KnowledgeArticle,
  NewArticle,
  ServiceReport,
} from '../../packages/contracts/src/service-knowledge.js'
import { saveOrg } from '../../packages/domain/src/service-profiles.js'

type Suggestions = { data: ArticleSuggestion[] }
async function setup(t: TestContext) {
  const f = await serviceFixture(t)
  const { project_id, portal, admin, customer, run, agent } = f
  const root = '/service/projects/' + project_id
  const list = root + '/articles'
  const portalPath = '/portal/' + portal.slug
  const search = portalPath + '/articles'
  const link = (id: string) => search + '/' + id
  const ticket = (id: string) => portalPath + '/requests/' + id
  const article: NewArticle = {
    portal_id: portal.id,
    title: 'Проверка заказа',
    body: 'Откройте настройки профиля.',
    language: 'ru',
    audience: 'BRAND',
    organization_ids: [],
    state: 'PUBLISHED',
  }
  const publish = (input: Partial<NewArticle> = {}) =>
    call<KnowledgeArticle>(admin, list, post({ ...article, ...input }), 201)
  const issue = (id: string) =>
    run(
      smoke.anna,
      async (tx) =>
        (
          await tx
            .selectFrom('service_requests')
            .select('issue_id')
            .where('id', '=', id)
            .executeTakeFirstOrThrow()
        ).issue_id,
    )
  const open = (id: string, request_id?: string) =>
    call<ArticleReading>(customer, link(id) + '/open', post({ request_id }))
  const attachTo = (id: string) => '/service/requests/' + id + '/articles'
  const day = (offset: number) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10)
  const range = 'from=' + day(-1) + '&to=' + day(1)
  const reports = root + '/reports?'
  const report = (query = '') => call<ServiceReport>(agent, reports + range + query)
  return {
    ...f,
    list,
    search,
    article,
    publish,
    ticket,
    link,
    issue,
    open,
    attachTo,
    day,
    reports,
    range,
    report,
  }
}
test('S1-09: public knowledge uses published versions, scoped suggestions and one vote per reader per revision', async (t) => {
  const { admin, agent, customer, second, list, article, search, publish, open, link, org_id } =
    await setup(t)
  await call(agent, list, post(article), 403)
  await call(admin, list, post({ ...article, portal_id: randomUUID() }), 404)
  await call(admin, list, post({ ...article, organization_ids: [org_id] }), 422)
  await call(
    admin,
    list,
    post({ ...article, audience: 'ORGANIZATIONS', organization_ids: [randomUUID()] }),
    422,
  )
  const draft = await publish({ state: 'DRAFT' })
  assert.equal(draft.published_revision_id, null)
  const manage = '/service/articles/' + draft.id
  const show = link(draft.id) + '/open',
    rate = link(draft.id) + '/rating'
  assert.deepEqual((await call<Suggestions>(customer, search)).data, [])
  await call(customer, show, post(), 404)
  await call(agent, manage, patch({ state: 'PUBLISHED' }), 403)
  await call(admin, manage, patch({ state: 'PUBLISHED' }, 5), 412)
  const published = await call<KnowledgeArticle>(admin, manage, patch({ state: 'PUBLISHED' }))
  assert.ok(published.published_revision_id)
  const draftAgain = await call<KnowledgeArticle>(
    admin,
    manage,
    patch({ body: 'Перезагрузите страницу.' }, published.version),
  )
  assert.equal(draftAgain.state, 'DRAFT')
  assert.equal(draftAgain.published_revision_id, published.published_revision_id)
  const release = await open(draft.id)
  assert.equal(release.body, article.body)
  assert.equal(release.revision_id, published.published_revision_id)
  const q = (value: string) =>
    call<Suggestions>(customer, search + '?q=' + encodeURIComponent(value) + '&language=ru')
  assert.equal((await q('перезагрузить')).data.length, 0)
  assert.equal((await q('!!!!')).data.length, 0)
  assert.equal((await q('проблема с заказом')).data[0]!.id, draft.id)
  const helpful = { helpful: true, revision_id: release.revision_id }
  const submit = post(helpful)
  assert.deepEqual(await call(customer, rate, submit), helpful)
  assert.deepEqual(await call(customer, rate, submit), helpful)
  await call(customer, rate, post({ ...helpful, helpful: false }), 409)
  assert.equal((await q('заказ')).data[0]!.current_rating, true)
  const other = await call<ArticleReading>(second, show, post())
  assert.equal(other.current_rating, null)
  await call(second, rate, post({ ...helpful, helpful: false }))
  const changed = await call<KnowledgeArticle>(
    admin,
    manage,
    patch({ state: 'PUBLISHED' }, draftAgain.version),
  )
  const updated = await open(draft.id)
  assert.equal(updated.body, draftAgain.body)
  assert.equal(updated.current_rating, null)
  assert.notEqual(updated.revision_id, release.revision_id)
  await call(customer, rate, post(helpful), 409)
  await call(customer, rate, post({ helpful: false, revision_id: updated.revision_id }))
  const hidden = await call<KnowledgeArticle>(admin, manage, patch({ state: 'ARCHIVED' }, changed.version))
  assert.equal(hidden.published_revision_id, null)
  await call(customer, show, post(), 404)
  assert.deepEqual((await q('заказ')).data, [])
  const english = await publish({ language: 'en', title: 'Order status', body: 'Check your profile.' })
  assert.equal((await call<Suggestions>(customer, search + '?q=orders&language=en')).data[0]!.id, english.id)
  assert.deepEqual((await q('orders')).data, [])
  for (let i = 0; i < 6; i++) await publish({ title: 'Настройки ' + i, body: 'Номер заказа' })
  const top = await publish({ title: 'Заказ' })
  const suggestions = (await q('заказа')).data
  assert.equal(suggestions.length, 5)
  assert.equal(suggestions[0]!.id, top.id, JSON.stringify(suggestions))
  assert.deepEqual(
    (await call<{ data: KnowledgeArticle[] }>(agent, list + '?portal_id=' + randomUUID())).data,
    [],
  )
  const page = await call<{ data: KnowledgeArticle[]; next_cursor: string }>(agent, list + '?limit=1')
  const more = await call<{ data: KnowledgeArticle[] }>(agent, list + '?limit=1&cursor=' + page.next_cursor)
  assert.notEqual(page.data[0]!.id, more.data[0]!.id)
})

test('S1-09: article links recheck current recipient, membership and visibility on open and command replay', async (t) => {
  const {
    agent,
    portal,
    customer,
    second,
    search,
    publish,
    link,
    create,
    org,
    run,
    ticket,
    attachTo,
    second_id,
  } = await setup(t)
  const article = await publish({ audience: 'ORGANIZATIONS', organization_ids: [org.id] })
  const request = await create(),
    request_id = request.id
  const path = ticket(request_id),
    show = link(article.id) + '/open'
  const reading = post({ request_id })
  const attach = post({ article_id: article.id })
  await call(customer, show, reading, 404)
  await call(agent, attachTo(request_id), attach)
  await call(agent, attachTo(request_id), attach)
  const view = await call<PortalRequest>(customer, path)
  assert.equal(view.replies.length, 1)
  assert.equal(view.replies[0]!.article_id, article.id)
  assert.ok(view.replies[0]!.body.endsWith(link(article.id) + '?request_id=' + request_id))
  assert.ok(!view.replies[0]!.body.includes(article.title))
  const right = await call<ArticleReading>(customer, show, reading)
  assert.deepEqual(await call(customer, show, reading), right)
  await call(second, show, post({ request_id }), 404)
  await call(customer, path + '/share', put({ shared_org_id: org.id }, view.version))
  await call(second, show, post({ request_id }))
  await run(smoke.anna, (tx, ctx) =>
    saveOrg(tx, ctx, portal.id, { name: org.name, active: true, user_ids: [second_id] }, org),
  )
  await call(customer, show, reading, 404)
  await call(
    customer,
    link(article.id) + '/rating',
    post({ revision_id: right.revision_id, helpful: true }),
    404,
  )
  await call(agent, attachTo(request_id), attach, 404)
  await call(agent, attachTo(request_id), post(attach.body), 404)
  assert.deepEqual((await call<Suggestions>(customer, search + '?language=ru')).data, [])
  assert.equal((await call<Suggestions>(second, search + '?language=ru')).data[0]!.id, article.id)
})
test('S1-09: closing enables one private CSAT for the requester only, even when the ticket is shared', async (t) => {
  const { customer, second, create, done, issue, ticket, org_id } = await setup(t)
  const r = await create(),
    path = ticket(r.id),
    vote = path + '/rating'
  assert.equal(r.can_rate, false)
  await call(customer, vote, post({ score: 4 }), 409)
  await call(customer, path + '/share', put({ shared_org_id: org_id }, r.version))
  await done(await issue(r.id))
  assert.equal((await call<PortalRequest>(customer, path)).can_rate, true)
  await call(second, vote, post({ score: 5 }), 404)
  await call(customer, vote, post({ score: 6 }), 422)
  await call(customer, vote, post({ score: 0 }), 422)
  const feedback = post({ score: 4, comment: 'Помогли с заказом.' })
  assert.deepEqual(await call(customer, vote, feedback), feedback.body)
  assert.deepEqual(await call(customer, vote, feedback), feedback.body)
  await call(customer, vote, post({ score: 3 }), 409)
  const mine = await call<PortalRequest>(customer, path)
  assert.equal(mine.can_rate, false)
  assert.deepEqual(mine.rating, feedback.body)
  const shared = await call<PortalRequest>(second, path)
  assert.equal(shared.can_rate, false)
  assert.equal(shared.rating, null)
})

test('S1-09: activity report uses event dates and current ACL, totals survive overlapping queues and empty denominators', async (t) => {
  const {
    agent,
    admin,
    customer,
    second,
    publish,
    create,
    open,
    link,
    ticket,
    attachTo,
    issue,
    done,
    project_id,
    reports,
    day,
    range,
    report,
    run,
  } = await setup(t)
  const empty = await report()
  assert.equal(empty.group_by, 'QUEUE')
  assert.equal(empty.total.average_rating, null)
  assert.equal(empty.total.article_positive_ratio, null)
  assert.deepEqual(empty.total.sla.RESOLUTION, { completed: 0, timely: 0, ratio: null })
  await call(agent, reports + 'from=' + day(1) + '&to=' + day(-1), {}, 422)
  await call(agent, reports + range + '&queue_id=' + randomUUID(), {}, 404)
  await call(customer, reports + range, {}, 403)
  const queue = await call<{ id: string }>(
    admin,
    '/service/queues',
    post({
      project_id,
      name: 'Обращения',
      jql: '',
      position: 1,
      parent_id: null,
      columns: ['key', 'summary'],
      sla: null,
    }),
    201,
  )
  const unassigned = await create(),
    closed = await create()
  const ref = await issue(closed.id)
  const current = await call<{ version: number }>(agent, '/issues/' + ref)
  await call(admin, '/issues/' + ref, patch({ assignee_id: smoke.ivan }, current.version))
  const article = await publish()
  await call(agent, attachTo(closed.id), post({ article_id: article.id }))
  const reader = await open(article.id, closed.id)
  const vote = link(article.id) + '/rating'
  await call(customer, vote, post({ helpful: true, request_id: closed.id, revision_id: reader.revision_id }))
  await call(second, link(article.id) + '/open', post())
  await call(second, vote, post({ helpful: false, revision_id: reader.revision_id }))
  await done(ref)
  await call(customer, ticket(closed.id) + '/rating', post({ score: 4 }))
  const all = await report()
  assert.equal(all.total.responses, 1)
  assert.equal(all.total.average_rating, 4)
  assert.equal(all.total.open, 1)
  assert.equal(all.total.article_opens, 2)
  assert.equal(all.total.article_ratings, 2)
  assert.equal(all.total.article_positive_ratio, 0.5)
  const cycles = await run(smoke.anna, (tx) =>
    tx
      .selectFrom('sla_cycles')
      .where('request_id', '=', closed.id)
      .where('finished_at', 'is not', null)
      .select(['metric', 'breached_at'])
      .execute(),
  )
  for (const metric of ['FIRST_RESPONSE', 'RESOLUTION'] as const) {
    const same = cycles.filter((c) => c.metric === metric)
    assert.ok(same.length > 0, metric)
    const timely = same.filter((c) => c.breached_at === null).length
    assert.deepEqual(all.total.sla[metric], { completed: same.length, timely, ratio: timely / same.length })
  }
  assert.equal(all.groups.filter((g) => g.metrics.responses === 1).length, 2)
  assert.equal(all.groups.find((g) => g.id === null)!.metrics.article_positive_ratio, 0)
  const filtered = await report('&queue_id=' + queue.id)
  assert.equal(filtered.groups.length, 1)
  assert.deepEqual(filtered.total, filtered.groups[0]!.metrics)
  assert.equal(filtered.total.article_positive_ratio, 1)
  assert.equal(filtered.total.article_opens, 1)
  const byAgent = await report('&group_by=AGENT&agent_id=' + smoke.ivan + '&queue_id=' + queue.id)
  assert.deepEqual(
    byAgent.groups.map((g) => g.id),
    [smoke.ivan],
  )
  assert.equal(byAgent.total.average_rating, 4)
  assert.equal(byAgent.total.open, 0)
  assert.equal((await report('&group_by=AGENT')).groups.find((g) => g.id === null)!.metrics.open, 1)
  const byDay = await report('&group_by=DATE')
  assert.deepEqual(byDay.total, all.total)
  assert.equal(
    byDay.groups.reduce((n, g) => n + g.metrics.responses, 0),
    1,
  )
  assert.ok(byDay.groups.every((g) => g.id && /^\d{4}-\d{2}-\d{2}$/.test(g.id)))
  const earlier = await call<ServiceReport>(agent, reports + 'from=' + day(-4) + '&to=' + day(-2))
  assert.deepEqual(earlier.total, empty.total)
  await done(await issue(unassigned.id))
  assert.equal((await report()).total.open, 0)
})
