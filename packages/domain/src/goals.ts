import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { GoalRow } from '../../db/src/goals-schema.js'
import type { GoalInput, Goal, GoalLink, GoalLinkInput } from '../../contracts/src/goals.js'
import type { Context } from './context.js'
import { lockAccess, invalidateAccess } from './access.js'
import { checkVersion, Problem, invalid } from './errors.js'
import { paging } from './members.js'
import { organizationPermissions } from './organization-policy.js'
import { projectVisible, issueVisible } from './permissions.js'
import { internalMember, activeMembers, announceChange, type TeamQuery } from './teams.js'

export type GoalQuery = TeamQuery & { team_id?: string }

export async function goalManager(tx: Tx, ctx: Context) {
  internalMember(ctx)
  return (await organizationPermissions(tx, ctx)).permissions.includes('goal.manage')
}

export function goalVisible(ctx: Context, manage: boolean) {
  return sql<boolean>`g.tenant_id=${ctx.tenant_id}::uuid and (
    ${manage}::boolean or g.team_id is null or g.owner_id=${ctx.user_id}::uuid or exists (
      select from public.team_members tm where tm.tenant_id=g.tenant_id and tm.team_id=g.team_id and tm.user_id=${ctx.user_id}::uuid
    ))`
}

function goals(tx: Tx, ctx: Context, manage: boolean) {
  return tx
    .selectFrom('goals as g')
    .selectAll('g')
    .where(goalVisible(ctx, manage))
    .select([
      sql<boolean>`(g.owner_id=${ctx.user_id}::uuid or ${manage}::boolean)`.as('can_edit'),
      sql<boolean>`exists(select from public.goal_subscriptions s where s.tenant_id=g.tenant_id
       and s.goal_id=g.id and s.user_id=${ctx.user_id}::uuid)`.as('subscribed'),
    ])
}

export async function goalAccess(tx: Tx, ctx: Context, id: string, write = false, lock = false) {
  const manage = await goalManager(tx, ctx)
  const q = goals(tx, ctx, manage).where('g.id', '=', id)
  const row = await (lock ? q.forUpdate() : q).executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  if (write && !row.can_edit) throw new Problem('FORBIDDEN')
  return row
}

// Данные связанных объектов не записываются ни в цель, ни в обновления.
// При каждом чтении заново вычисляем права для всех ссылок страницы.
export async function goalLinks(tx: Tx, ctx: Context, ids: string[]) {
  if (!ids.length) return []
  const rows = await tx
    .selectFrom('goal_links as l')
    .leftJoin('issues as i', (join) => join.onRef('i.id', '=', 'l.issue_id').on(issueVisible(ctx)))
    .leftJoin('issue_types as it', 'it.id', 'i.type_id')
    .leftJoin('projects as p', (join) =>
      join.onRef('p.id', '=', 'l.project_id').on(projectVisible(ctx, 'p', true)),
    )
    .where('l.goal_id', 'in', ids)
    .where(sql<boolean>`(i.id is not null or p.id is not null)`)
    .select([
      'l.goal_id',
      'l.id',
      'l.kind',
      'l.is_primary',
      'l.sync_name',
      'l.sync_dates',
      'l.sync_labels',
      'it.level',
      'i.start_date',
      'i.due_date',
      sql<string>`coalesce(i.id,p.id)`.as('target_id'),
      sql<string>`coalesce(i.key,p.key)`.as('key'),
      sql<string>`coalesce(i.summary,p.name)`.as('name'),
      sql<
        string[]
      >`array(select label from public.issue_labels il where il.tenant_id=l.tenant_id and il.issue_id=i.id order by label)`.as(
        'labels',
      ),
    ])
    .orderBy('l.is_primary', 'desc')
    .orderBy('l.id')
    .execute()
  return rows.map(
    ({
      id,
      goal_id,
      target_id,
      key,
      name,
      kind,
      level,
      is_primary,
      sync_name,
      sync_dates,
      sync_labels,
      start_date,
      due_date,
      labels,
    }) => {
      const primary = is_primary && level === 1
      const link: GoalLink = {
        id,
        target_id,
        key,
        name,
        kind: kind === 'PROJECT' ? kind : level === 1 ? 'EPIC' : 'ISSUE',
        primary,
        sync_name: primary && sync_name,
        sync_dates: primary && sync_dates,
        sync_labels: primary && sync_labels,
      }
      return { goal_id, link, start_date, due_date, labels }
    },
  )
}
type Links = Awaited<ReturnType<typeof goalLinks>>

function projectGoal(row: GoalRow & Pick<Goal, 'can_edit' | 'subscribed'>, sources: Links): Goal {
  const {
    id,
    owner_id,
    team_id,
    version,
    description,
    state,
    unit,
    baseline,
    target,
    current_value: current,
    can_edit,
    subscribed,
  } = row
  const links = sources.filter((s) => s.goal_id === row.id)
  const epic = links.find((s) => s.link.primary)
  const dates = epic?.link.sync_dates && epic.start_date && epic.due_date && epic.start_date <= epic.due_date
  const ratio =
    current !== null && baseline !== null && target !== null && target !== baseline
      ? (current - baseline) / (target - baseline)
      : null
  const progress = Number.isFinite(ratio) ? ratio : null
  return {
    id,
    owner_id,
    team_id,
    version: Number(version),
    description,
    state,
    unit,
    baseline,
    target,
    current,
    can_edit,
    subscribed,
    name: epic?.link.sync_name ? epic.link.name : row.name,
    labels: epic?.link.sync_labels ? epic.labels : row.labels,
    start_date: dates ? epic.start_date! : row.start_date,
    end_date: dates ? epic.due_date! : row.end_date,
    links: links.map((s) => s.link),
    progress,
    display_percent: progress === null ? null : Math.min(100, Math.max(0, progress * 100)),
  }
}

export async function getGoal(tx: Tx, ctx: Context, id: string) {
  const row = await goalAccess(tx, ctx, id)
  return projectGoal(row, await goalLinks(tx, ctx, [id]))
}

export async function listGoals(tx: Tx, ctx: Context, secret: string, query: GoalQuery) {
  const page = paging(ctx, secret, 'goals', query),
    after = page.position<string>()
  const rows = await goals(tx, ctx, await goalManager(tx, ctx))
    .$if(!!query.team_id, (q) => q.where('g.team_id', '=', query.team_id!))
    .$if(!!after, (q) => q.where('g.id', '>', after!))
    .orderBy('g.id')
    .limit(page.size + 1)
    .execute()
  const sources = await goalLinks(
    tx,
    ctx,
    rows.map((r) => r.id),
  )
  return page.finish(
    rows.map((r) => projectGoal(r, sources)),
    (r) => r.id,
  )
}

// Клиент может отправить неизменённые значения из карточки. Не переносим
// их в собственные поля цели, даже если доступ к эпику успели отозвать.
async function protectSynced(
  tx: Tx,
  ctx: Context,
  current: Awaited<ReturnType<typeof goalAccess>>,
  patch: Partial<GoalInput>,
) {
  const primary = await tx
    .selectFrom('goal_links')
    .where('goal_id', '=', current.id)
    .where('is_primary', '=', true)
    .select(['sync_name', 'sync_dates', 'sync_labels'])
    .executeTakeFirst()
  if (!primary) return
  const shown = projectGoal(current, await goalLinks(tx, ctx, [current.id]))
  for (const field of ['name', 'start_date', 'end_date', 'labels'] as const) {
    const synced =
      field === 'name' ? primary.sync_name : field === 'labels' ? primary.sync_labels : primary.sync_dates
    if (!synced || patch[field] === undefined) continue
    if (JSON.stringify(shown[field]) !== JSON.stringify(patch[field])) throw new Problem('CONFLICT')
    delete patch[field]
  }
}

export async function saveGoal(
  tx: Tx,
  ctx: Context,
  input: Partial<GoalInput>,
  id?: string,
  version?: number,
) {
  const manage = await goalManager(tx, ctx)
  const mayChangeAccess = !!id && (input.team_id !== undefined || input.owner_id !== undefined)
  if (mayChangeAccess) await lockAccess(tx, ctx)
  const current = id ? await goalAccess(tx, ctx, id, true, true) : null
  const patch = { ...input }
  if (current) {
    checkVersion(current.version, version)
    await protectSynced(tx, ctx, current, patch)
  }
  const owner_id = patch.owner_id?.toLowerCase() ?? current?.owner_id ?? ctx.user_id
  if (owner_id !== (current?.owner_id ?? ctx.user_id) && !manage) throw new Problem('FORBIDDEN')
  if (!current || patch.owner_id) await activeMembers(tx, [owner_id])
  const team_id =
    patch.team_id === undefined ? (current?.team_id ?? null) : (patch.team_id?.toLowerCase() ?? null)
  if (team_id && current?.team_id !== team_id) {
    const team = await tx
      .selectFrom('teams as t')
      .where('t.id', '=', team_id)
      .$if(!manage, (q) =>
        q.where(sql<boolean>`exists(select from public.team_members tm
        where tm.tenant_id=t.tenant_id and tm.team_id=t.id and tm.user_id=${ctx.user_id}::uuid)`),
      )
      .select('t.id')
      .executeTakeFirst()
    if (!team) throw new Problem('NOT_FOUND')
  }
  const fields = {
    owner_id,
    team_id,
    name: patch.name ?? current!.name,
    description: patch.description ?? current?.description ?? '',
    start_date: patch.start_date ?? current!.start_date,
    end_date: patch.end_date ?? current!.end_date,
    labels: patch.labels ?? current?.labels ?? [],
    state: patch.state ?? current?.state ?? 'ON_TRACK',
    unit: patch.unit === undefined ? (current?.unit ?? null) : patch.unit,
    baseline: patch.baseline === undefined ? (current?.baseline ?? null) : patch.baseline,
    target: patch.target === undefined ? (current?.target ?? null) : patch.target,
    current_value: patch.current === undefined ? (current?.current_value ?? null) : patch.current,
  }
  if (fields.start_date > fields.end_date) invalid('end_date', 'DATE_ORDER')
  const count = [fields.unit, fields.baseline, fields.target, fields.current_value].filter(
    (v) => v !== null,
  ).length
  if (count !== 0 && count !== 4) invalid('current', 'INCOMPLETE_SCALE')
  const row = current
    ? await tx
        .updateTable('goals')
        .set({ ...fields, version: version! + 1, updated_at: new Date() })
        .where('id', '=', current.id)
        .returningAll()
        .executeTakeFirstOrThrow()
    : await tx
        .insertInto('goals')
        .values({ ...fields, tenant_id: ctx.tenant_id })
        .returningAll()
        .executeTakeFirstOrThrow()
  if (current && (current.team_id !== row.team_id || current.owner_id !== row.owner_id))
    await invalidateAccess(tx, ctx)
  await announceChange(tx, ctx, 'goal', row, current ? 'updated' : 'created')
  return getGoal(tx, ctx, row.id)
}

async function validateLinks(tx: Tx, ctx: Context, links: GoalLinkInput[]) {
  if (links.filter((l) => l.primary).length > 1) invalid('links', 'MULTIPLE_PRIMARY')
  const projects: string[] = [],
    issues: string[] = []
  for (const link of links) {
    if (link.primary ? link.kind !== 'EPIC' : link.sync_name || link.sync_dates || link.sync_labels)
      invalid('links', 'PRIMARY_EPIC_REQUIRED')
    const targets = link.kind === 'PROJECT' ? projects : issues
    if (targets.includes(link.target_id)) invalid('links', 'DUPLICATE')
    targets.push(link.target_id)
  }
  if (projects.length) {
    const found = await tx
      .selectFrom('projects as p')
      .where('p.id', 'in', projects)
      .where(projectVisible(ctx, 'p', true))
      .select('p.id')
      .execute()
    if (found.length !== projects.length) throw new Problem('NOT_FOUND')
  }
  if (issues.length) {
    const found = await tx
      .selectFrom('issues as i')
      .innerJoin('issue_types as it', 'it.id', 'i.type_id')
      .where('i.id', 'in', issues)
      .where(issueVisible(ctx))
      .select(['i.id', 'it.level'])
      .execute()
    if (found.length !== issues.length) throw new Problem('NOT_FOUND')
    for (const issue of found) {
      const link = links.find((l) => l.kind !== 'PROJECT' && l.target_id === issue.id)!
      if ((link.kind === 'EPIC') !== (issue.level === 1)) invalid('links', 'WRONG_KIND')
    }
  }
}

export async function setGoalLinks(
  tx: Tx,
  ctx: Context,
  id: string,
  input: GoalLinkInput[],
  version?: number,
) {
  await lockAccess(tx, ctx)
  const current = await goalAccess(tx, ctx, id, true, true)
  checkVersion(current.version, version)
  const links = input.map((l) => ({ ...l, target_id: l.target_id.toLowerCase() }))
  await validateLinks(tx, ctx, links)
  const visible = (await goalLinks(tx, ctx, [id])).map((s) => s.link)
  // Замена видимой части списка не может удалить скрытые от редактора связи.
  if (visible.length)
    await tx
      .deleteFrom('goal_links')
      .where('goal_id', '=', id)
      .where(
        'id',
        'in',
        visible.map((l) => l.id),
      )
      .execute()
  const hidden = await tx.selectFrom('goal_links').where('goal_id', '=', id).select('is_primary').execute()
  if (
    hidden.length + links.length > 100 ||
    (hidden.some((l) => l.is_primary) && links.some((l) => l.primary))
  )
    throw new Problem('CONFLICT')
  if (links.length) {
    const rows = links.map((link) => {
      const prior = visible.find((v) => v.kind === link.kind && v.target_id === link.target_id)
      return {
        id: prior?.id,
        tenant_id: ctx.tenant_id,
        goal_id: id,
        kind: link.kind,
        project_id: link.kind === 'PROJECT' ? link.target_id : null,
        issue_id: link.kind !== 'PROJECT' ? link.target_id : null,
        is_primary: link.primary ?? false,
        sync_name: link.sync_name ?? false,
        sync_dates: link.sync_dates ?? false,
        sync_labels: link.sync_labels ?? false,
      }
    })
    await tx.insertInto('goal_links').values(rows).execute()
  }
  const row = await tx
    .updateTable('goals')
    .set({ updated_at: new Date(), version: version! + 1 })
    .where('id', '=', id)
    .returningAll()
    .executeTakeFirstOrThrow()
  await invalidateAccess(tx, ctx)
  await announceChange(tx, ctx, 'goal', row, 'linked')
  return getGoal(tx, ctx, id)
}
