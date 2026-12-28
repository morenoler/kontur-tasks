import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { IdeaDeliveryInput, IdeaProgress, IdeaProgressQuery } from '../../contracts/src/ideas.js'
import type { PageQuery } from '../../contracts/src/access.js'
import type { Context } from './context.js'
import { checkVersion, Problem } from './errors.js'
import { bumpIdea } from './ideas.js'
import { requireIdea } from './idea-read.js'
import { createIssue, lockAccessibleIssue } from './issues.js'
import { issueVisible, requireProject } from './permissions.js'
import { paging } from './members.js'

export async function authorizeWork(tx: Tx, actor: Context, issueId: string) {
  const issue = await tx
    .selectFrom('issues as i')
    .select('i.id')
    .where('i.id', '=', issueId)
    .where(issueVisible(actor))
    .executeTakeFirst()
  if (!issue) throw new Problem('NOT_FOUND')
}

export async function authorizeDelivery(tx: Tx, actor: Context, ideaId: string, input: IdeaDeliveryInput) {
  await requireIdea(tx, actor, ideaId, 'edit')
  if ('issue_id' in input) await authorizeWork(tx, actor, input.issue_id)
  else await requireProject(tx, actor, input.new_issue.project_id, 'issue.create')
}

export async function deliverIdea(
  tx: Tx,
  actor: Context,
  idea_id: string,
  input: IdeaDeliveryInput,
  expected?: number,
) {
  const { row } = await requireIdea(tx, actor, idea_id, 'edit', true)
  checkVersion(row.version, expected)
  let issue
  if ('new_issue' in input) {
    const { project_id, ...body } = input.new_issue
    issue = await createIssue(tx, actor, project_id, body)
  } else {
    issue = (await lockAccessibleIssue(tx, actor, input.issue_id, 'project.view')).row
  }
  const inserted = await tx
    .insertInto('idea_deliveries')
    .values({ tenant_id: actor.tenant_id, idea_id, issue_id: issue.id })
    .onConflict((c) => c.columns(['tenant_id', 'idea_id', 'issue_id']).doNothing())
    .returning('id')
    .executeTakeFirst()
  if (!inserted) throw new Problem('CONFLICT')
  const version = await bumpIdea(tx, actor, idea_id, 'delivery_added')
  return { id: inserted.id, version, issue: { id: issue.id, key: issue.key, summary: issue.summary } }
}

export async function undeliverIdea(tx: Tx, actor: Context, idea: string, id: string, expected?: number) {
  const { row } = await requireIdea(tx, actor, idea, 'edit', true)
  checkVersion(row.version, expected)
  const link = await tx
    .selectFrom('idea_deliveries')
    .where('idea_id', '=', idea)
    .where('id', '=', id)
    .select('issue_id')
    .executeTakeFirst()
  if (!link) throw new Problem('NOT_FOUND')
  await authorizeWork(tx, actor, link.issue_id)
  if (row.stage === 'DELIVERING') {
    const other = await tx
      .selectFrom('idea_deliveries as d')
      .innerJoin('issues as i', 'i.id', 'd.issue_id')
      .where('d.idea_id', '=', idea)
      .where('d.id', '!=', id)
      .where(issueVisible(actor))
      .select('d.id')
      .limit(1)
      .executeTakeFirst()
    if (!other) throw new Problem('CONFLICT')
  }
  await tx.deleteFrom('idea_deliveries').where('id', '=', id).execute()
  await bumpIdea(tx, actor, idea, 'delivery_removed')
}

export async function ideaDeliveries(
  tx: Tx,
  actor: Context,
  secret: string,
  idea: string,
  params: PageQuery,
) {
  await requireIdea(tx, actor, idea)
  const page = paging(actor, secret, 'idea.deliveries', { ...params, idea })
  const cursor = page.position<string>()
  let query = tx
    .selectFrom('idea_deliveries as d')
    .innerJoin('issues as i', 'i.id', 'd.issue_id')
    .innerJoin('issue_types as t', 't.id', 'i.type_id')
    .innerJoin('statuses as st', 'st.id', 'i.status_id')
    .where('d.idea_id', '=', idea)
    .where(issueVisible(actor))
    .select(['d.id', 'i.id as issue_id', 'i.summary', 'i.key', 'st.category', 't.level', 'i.points'])
  if (cursor) query = query.where('d.id', '>', cursor)
  const rows = await query
    .orderBy('d.id')
    .limit(page.size + 1)
    .execute()
  return page.finish(
    rows.map((r) => ({
      id: r.id,
      issue: { id: r.issue_id, key: r.key, summary: r.summary },
      category: r.category,
      level: r.level,
      points: r.points === null ? null : Number(r.points),
    })),
    (row) => row.id,
  )
}

export async function ideaProgress(
  tx: Tx,
  actor: Context,
  idea: string,
  params: IdeaProgressQuery,
): Promise<IdeaProgress> {
  const { row } = await requireIdea(tx, actor, idea)
  const mode = params.mode ?? row.mode
  const level = params.level === undefined ? row.level : Number(params.level)
  // UNION deduplicates direct and inherited links at every depth, including overlapping epics.
  // Compute visibility in the same snapshot as the denominator. Never return partial counts.
  const result = await sql<{ percent: string | null }>`
    with recursive work(id) as (
      select i.id from public.idea_deliveries d
      join public.issues i on i.tenant_id=d.tenant_id and i.id=d.issue_id
      join public.projects p on p.id=i.project_id and p.tenant_id=i.tenant_id
      where d.tenant_id=${actor.tenant_id}::uuid and d.idea_id=${idea}::uuid
        and p.archived_at is null and i.deleted_at is null and i.archived_at is null
      union
      select child.id from work w
      join public.issues child on child.parent_id=w.id and child.tenant_id=${actor.tenant_id}::uuid
      join public.projects p on p.id=child.project_id and p.tenant_id=child.tenant_id
      where p.archived_at is null and child.deleted_at is null and child.archived_at is null
    ), weighted as (
      select ${issueVisible(actor)} as visible, t.level=${level}::int as selected,
        st.category='DONE' as done, ${mode === 'POINTS' ? sql`i.points` : sql`1::numeric`} as weight
      from work w join public.issues i on i.id=w.id
      join public.issue_types t on t.id=i.type_id join public.statuses st on st.id=i.status_id
    )
    select case when bool_and(visible) and bool_and(not selected or weight is not null)
      then round(100 * coalesce(sum(weight) filter(where selected and done),0) /
             nullif(sum(weight) filter(where selected),0), 6)
    end as percent from weighted`.execute(tx)
  const percent = result.rows[0]!.percent
  return { mode, level, percent: percent === null ? null : Number(percent) }
}
