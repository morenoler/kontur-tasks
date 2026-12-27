import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, test } from 'node:test'
import { sql, type RawBuilder } from 'kysely'
import pg from 'pg'
import { temporaryDatabase } from '../fixtures/database.js'
import { withTenant, type Tx } from '../../packages/db/src/index.js'
import { seedSmoke, smoke } from '../../packages/db/src/seed.js'
import { seedProjects, smokeProjects } from '../../packages/db/src/seed-projects.js'
import { asMember } from '../../packages/domain/src/context.js'
import { createIssue } from '../../packages/domain/src/issues.js'
import { getComments, getHistory } from '../../packages/domain/src/comments.js'
import { issueVisible } from '../../packages/domain/src/permissions.js'
import { searchIssues } from '../../packages/domain/src/search.js'

const { db, config, close, adminUrl } = await temporaryDatabase()
const { north, south, anna, ivan, owner } = smoke
const project = smokeProjects.north
const subject = (user_id: string, tenant_id: string = north) => ({
  tenant_id,
  user_id,
  trace_id: randomUUID(),
})
const size = 4000
let issueId: string
let epicId: string
let southIssue: string
let review: string

before(async () => {
  await seedSmoke(db, config, randomUUID())
  await seedProjects(db, config)
  // Use real domain objects as prototypes, then bulk-load an isolated planner dataset.
  await asMember(db, subject(owner, south), async (tx, ctx) => {
    const type = await tx
      .selectFrom('issue_types')
      .select('id')
      .where('code', '=', 'BUG')
      .executeTakeFirstOrThrow()
    southIssue = (await createIssue(tx, ctx, smokeProjects.south, { type_id: type.id, summary: 'Юг' })).id
  })
  await asMember(db, subject(anna), async (tx, ctx) => {
    const epic = await tx
      .selectFrom('issue_types')
      .select('id')
      .where('code', '=', 'EPIC')
      .executeTakeFirstOrThrow()
    review = (
      await tx.selectFrom('statuses').select('id').where('code', '=', 'REVIEW').executeTakeFirstOrThrow()
    ).id
    epicId = (await createIssue(tx, ctx, project, { type_id: epic.id, summary: 'План' })).id
    issueId = (await createIssue(tx, ctx, project, { type_id: smokeProjects.bug, summary: 'Карточка' })).id
    await sql`WITH loaded AS (
      INSERT INTO public.issues(
        tenant_id,project_id,type_id,status_id,priority_id,workflow_version_id,
        creator_id,reporter_id,assignee_id,parent_id,key,summary,due_date,created_at,updated_at,archived_at
      )
      SELECT tenant_id,project_id,type_id,CASE WHEN n%8=0 THEN ${review}::uuid ELSE status_id END,
        priority_id,workflow_version_id,creator_id,reporter_id,
        CASE WHEN n%10=0 THEN ${ivan}::uuid END,CASE WHEN n%80=0 THEN ${epicId}::uuid END,
        'SHOP-'||(n+43),CASE WHEN n=69 THEN 'Beacon multilingual' ELSE 'Номер '||n END,
        date '2026-03-01'+(n%365),now()-n*interval '1 second',now()-n*interval '1 second',
        CASE WHEN n%17=0 THEN now() END
      FROM public.issues CROSS JOIN generate_series(1,${size}::integer) n
      WHERE tenant_id=${north}::uuid AND id=${issueId}::uuid
      RETURNING tenant_id,id,key
    ) INSERT INTO public.issue_keys(tenant_id,issue_id,key) SELECT tenant_id,id,key FROM loaded`.execute(tx)
    await sql`UPDATE public.projects SET next_number=${size + 44} WHERE id=${project}::uuid`.execute(tx)
    await sql`INSERT INTO public.issue_changes(tenant_id,issue_id,actor_id,issue_version,kind)
      SELECT tenant_id,id,creator_id,1,'issue.created' FROM public.issues
      WHERE project_id=${project}::uuid AND id NOT IN (${issueId}::uuid,${epicId}::uuid)`.execute(tx)
    await sql`INSERT INTO public.issue_changes(tenant_id,issue_id,actor_id,issue_version,kind)
      SELECT ${north}::uuid,${issueId}::uuid,${anna}::uuid,n,'issue.updated' FROM generate_series(2,151) n`.execute(
      tx,
    )
    await sql`UPDATE public.issues SET version=151 WHERE id=${issueId}::uuid`.execute(tx)
    await sql`INSERT INTO public.comments(tenant_id,issue_id,author_id,body,visibility)
      SELECT ${north}::uuid,${issueId}::uuid,${anna}::uuid,'Сообщение '||n,'SHARED' FROM generate_series(1,150) n`.execute(
      tx,
    )
    await sql`INSERT INTO public.issue_links(tenant_id,source_id,target_id,kind)
      SELECT tenant_id,source_id,target_id,'BLOCKS' FROM (
        SELECT tenant_id,id AS source_id,lead(id) OVER (ORDER BY key) AS target_id
        FROM public.issues WHERE project_id=${project}::uuid AND archived_at IS NULL
      ) edges WHERE target_id IS NOT NULL`.execute(tx)
  })
  // Only collect statistics as owner. All plans and reads below use the ordinary app role.
  const statistics = new pg.Client({ connectionString: adminUrl })
  try {
    await statistics.connect()
    await statistics.query(
      'ANALYZE public.issues, public.issue_keys, public.issue_changes, public.issue_links, public.comments, public.project_members, public.projects',
    )
  } finally {
    await statistics.end()
  }
})
after(close)

test('A2-06 valid tenant-first unique keys, active-only filtering, separate GIN indexes and delivery readiness', async () => {
  const { rows } = await sql<{ name: string; definition: string }>`
    SELECT i.relname AS name,pg_get_indexdef(i.oid) AS definition FROM pg_catalog.pg_index x
    JOIN pg_catalog.pg_class i ON i.oid=x.indexrelid
    WHERE x.indisvalid AND x.indisready AND i.relnamespace='public'::regnamespace
  `.execute(db)
  const definitions = new Map(rows.map((x) => [x.name, x.definition]))
  for (const table of ['projects', 'issues', 'issue_keys']) {
    assert.match(definitions.get(table + '_tenant_id_key_key') ?? '', /UNIQUE .*\(tenant_id, key\)/)
  }
  for (const index of ['issues_board', 'issues_assignee', 'issues_project_active']) {
    assert.match(
      definitions.get(index) ?? '',
      /\(tenant_id, .*WHERE .*archived_at IS NULL.*deleted_at IS NULL/,
    )
  }
  assert.match(definitions.get('projects_active') ?? '', /\(tenant_id, name, id\).*archived_at IS NULL/)
  assert.match(definitions.get('issues_parent') ?? '', /\(tenant_id, parent_id\).*parent_id IS NOT NULL/)
  assert.match(
    definitions.get('issue_changes_tenant_id_issue_id_issue_version_key') ?? '',
    /UNIQUE .*\(tenant_id, issue_id, issue_version\)/,
  )
  assert.match(
    definitions.get('deliveries_ready') ?? '',
    /\(tenant_id, next_at, id\) WHERE .*state = 'PENDING'/,
  )
  assert.match(definitions.get('issues_document_gin') ?? '', /USING gin \(search_document\)/)
  assert.match(definitions.get('issues_summary_trgm') ?? '', /USING gin .*lower\(summary\).*gin_trgm_ops/)
  assert.match(
    definitions.get('comments_internal_document_gin') ?? '',
    /USING gin .*to_tsvector.*visibility = 'INTERNAL'.*deleted_at IS NULL/,
  )
})

interface Plan {
  'Index Name'?: string
  'Node Type': string
  'Relation Name'?: string
  'Actual Rows': number
  Plans?: Plan[]
}
async function explain(tx: Tx, query: RawBuilder<unknown>) {
  const result = await sql<{ 'QUERY PLAN': { Plan: Plan }[] }>`
    EXPLAIN (ANALYZE, FORMAT JSON, COSTS OFF, TIMING OFF, SUMMARY OFF) ${query}
  `.execute(tx)
  const root = result.rows[0]!['QUERY PLAN'][0]!.Plan
  const flatten = (p: Plan): Plan[] => [p, ...(p.Plans ?? []).flatMap(flatten)]
  const nodes = flatten(root)
  return {
    indexes: nodes.map((p) => p['Index Name']).filter(Boolean),
    scans: nodes.filter((p) => p['Relation Name'] === 'issues').map((p) => p['Index Name'] ?? p['Node Type']),
    rows: root['Actual Rows'],
  }
}

test('A2-06 EXPLAIN ANALYZE observes active board, due date, parent, history and both link directions with ACL', async (t) => {
  await asMember(db, subject(ivan), async (tx, ctx) => {
    const issues = sql`SELECT i.id FROM public.issues i WHERE ${issueVisible(ctx, 'i', true)}`
    const history = sql`SELECT h.id FROM public.issue_changes h JOIN public.issues i
      ON i.tenant_id=h.tenant_id AND i.id=h.issue_id WHERE ${issueVisible(ctx, 'i', true)}
      AND h.tenant_id=${north}::uuid AND h.issue_id=${issueId}::uuid`
    const links = sql`SELECT l.id FROM public.issue_links l
      JOIN public.issues src ON src.id=l.source_id AND src.tenant_id=l.tenant_id
      JOIN public.issues dst ON dst.id=l.target_id AND dst.tenant_id=l.tenant_id
      WHERE ${issueVisible(ctx, 'src', true)} AND ${issueVisible(ctx, 'dst', true)}
        AND l.tenant_id=${north}::uuid`
    const queries = {
      issues_board: sql`${issues} AND i.project_id=${project}::uuid AND i.status_id=${review}::uuid
        ORDER BY i.updated_at DESC,i.id LIMIT 51`,
      issues_assignee: sql`${issues} AND i.assignee_id=${ivan}::uuid ORDER BY i.due_date,i.id LIMIT 51`,
      issues_parent: sql`${issues} AND i.parent_id=${epicId}::uuid LIMIT 51`,
      issue_changes_timeline: sql`${history} ORDER BY h.occurred_at DESC,h.id DESC LIMIT 51`,
      issue_links_forward: sql`${links} AND l.source_id=${issueId}::uuid`,
      issue_links_reverse: sql`${links} AND l.target_id=${issueId}::uuid`,
    }
    for (const [index, query] of Object.entries(queries)) {
      const plan = await explain(tx, query)
      t.diagnostic(index + ' → ' + plan.rows + ' rows, ' + plan.indexes.join(', '))
      assert.ok(plan.rows > 0 && plan.rows <= 51, index)
      assert.ok(plan.indexes.includes(index), index + ' absent in ' + JSON.stringify(plan))
    }
    const term = await explain(tx, sql`${issues} AND i.search_document @@ plainto_tsquery('simple','beacon')`)
    t.diagnostic('Full text with RLS → ' + term.scans.join(', '))
    assert.equal(term.rows, 1)
  })
})

test('A2-06 link indexes reject duplicates, reversed RELATES, same-issue and foreign-tenant edges', async () => {
  const link = (source: string, target: string, kind: string) =>
    withTenant(db, north, (tx) =>
      sql`
    INSERT INTO public.issue_links(tenant_id,source_id,target_id,kind)
    VALUES (${north}::uuid,${source}::uuid,${target}::uuid,${kind})
  `.execute(tx),
    )
  await assert.rejects(link(issueId, issueId, 'BLOCKS'), { code: '23514' })
  await assert.rejects(link(issueId, southIssue, 'BLOCKS'), { code: '23503' })
  await assert.rejects(link(southIssue, issueId, 'DUPLICATES'), { code: '23503' })
  const [a, b] = [issueId, epicId].sort() as [string, string]
  await link(a, b, 'RELATES')
  await assert.rejects(link(a, b, 'RELATES'), { code: '23505' })
  await assert.rejects(link(b, a, 'RELATES'), { code: '23514' })
  const hidden = await withTenant(db, south, (tx) => sql`SELECT id FROM public.issue_links`.execute(tx))
  assert.equal(hidden.rows.length, 0)
})

test('A2-06 page queries stay bounded at 1 and 100 rows, including keyset seeks and inaccessible projects', async (t) => {
  let requests = 0
  const counted = db.withPlugin({
    transformQuery({ node }) {
      requests++
      return node
    },
    transformResult({ result }) {
      return Promise.resolve(result)
    },
  })
  const secret = config.SESSION_SECRET
  const jql = 'project = SHOP'
  const fields = ['key', 'summary', 'status', 'type', 'priority', 'assignee', 'reporter', 'parent']
  await asMember(counted, subject(ivan), async (tx, ctx) => {
    const pages = {
      search: (limit: number, cursor?: string) =>
        searchIssues(tx, ctx, secret, { jql, fields, limit, cursor }),
      catalog: (limit: number, cursor?: string) =>
        searchIssues(tx, ctx, secret, {
          jql: jql + ' AND type = BUG AND priority = NORMAL',
          fields,
          limit,
          cursor,
        }),
      comments: (limit: number, cursor?: string) => getComments(tx, ctx, secret, issueId, { limit, cursor }),
      history: (limit: number, cursor?: string) => getHistory(tx, ctx, secret, issueId, { limit, cursor }),
    }
    for (const [name, read] of Object.entries(pages)) {
      const counts: number[] = []
      let previous: string | undefined
      for (const limit of [1, 100, 100]) {
        requests = 0
        const page = await read(limit, previous)
        counts.push(requests)
        assert.ok(page.data.length > 0 && page.data.length <= limit)
        if (!previous) assert.equal(page.data.length, limit)
        if (limit === 100 && !previous) {
          assert.ok(page.next_cursor)
          previous = page.next_cursor
        }
      }
      t.diagnostic(name + ' → SQL per 1 / 100 / next page: ' + counts.join(' / '))
      const budget = name === 'search' ? 1 : 2
      assert.deepEqual(counts, [budget, budget, budget], name)
    }
  })
  const none = await asMember(counted, subject(owner), (tx, ctx) =>
    searchIssues(tx, ctx, secret, { jql, fields, limit: 100 }),
  )
  assert.deepEqual(none.data, [])
  assert.equal(none.next_cursor, null)
  await assert.rejects(
    asMember(counted, subject(owner), (tx, ctx) => getHistory(tx, ctx, secret, issueId)),
    { code: 'NOT_FOUND' },
  )
})
