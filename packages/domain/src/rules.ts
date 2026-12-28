import { validateHttpAction } from './integration-actions.js'
import { randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import type { RuleDetail, RuleDraft, RuleScope } from '../../contracts/src/rules.js'
import type { Tx } from '../../db/src/index.js'
import type { RuleRevision, RuleRow } from '../../db/src/rules-schema.js'
import { lockAccess } from './access.js'
import { audit } from './audit.js'
import { activeContext, manager, requireManager, type Context } from './context.js'
import { invalid, Problem, checkVersion } from './errors.js'
import { emitEvent } from './events.js'
import { requireFeature } from './features.js'
import { paging } from './members.js'
import { requireProject } from './permissions.js'
import { getPolicy, publishPolicy } from './policy.js'
import { checkGraph } from './rule-model.js'
import { scheduleAt } from './rule-time.js'
import { prepareSearch } from './search.js'

export type RuleQuery = { project_id: string; limit?: number; cursor?: string }
export async function editableProjects(tx: Tx, ctx: Context, scope: RuleScope) {
  if (scope.kind !== 'PROJECT') requireManager(ctx)
  const ids =
    scope.kind === 'PROJECT'
      ? [scope.project_id]
      : scope.kind === 'PROJECT_SET'
        ? [...scope.project_ids]
        : (await tx.selectFrom('projects').select('id').where('archived_at', 'is', null).execute()).map(
            (row) => row.id,
          )
  if (!ids.length) invalid('scope', 'EMPTY')
  const projects = ids.map((id) => id.toLowerCase()).sort()
  if (new Set(projects).size !== projects.length) invalid('scope', 'DUPLICATE')
  for (const id of projects) await requireProject(tx, ctx, id, 'automation.manage')
  return projects
}

// A service account is scoped to one project, never a project administrator.
// Reuse even a suspended record. Publishing must not silently restore access.
async function serviceActor(tx: Tx, ctx: Context, project_id: string) {
  const found = await tx
    .selectFrom('rule_agents')
    .select('user_id')
    .where('project_id', '=', project_id)
    .executeTakeFirst()
  if (found) return found.user_id
  const tenant_id = ctx.tenant_id,
    user_id = randomUUID()
  await sql`insert into public.users (id,name,email,password_hash,rule_service) values(
      ${user_id}::uuid,'Автоматизация',${user_id + '@rules.invalid'},'!',true)`.execute(tx)
  await tx.insertInto('memberships').values({ tenant_id, user_id, role: 'member' }).execute()
  await tx.insertInto('rule_agents').values({ tenant_id, user_id, project_id }).execute()
  const access = await requireProject(tx, ctx, project_id, 'automation.manage')
  if (access.permissions.includes('project.configure')) {
    // Limit this non-login principal to rule commands. Preserve all prior
    // policy entries and use the normal auditable policy revision machinery.
    const policy = await getPolicy(tx, ctx, project_id)
    const subject = { user_id }
    const commands = [
      'issue.create',
      'issue.edit',
      'issue.assign',
      'issue.transition',
      'issue.resolve',
      'issue.close',
      'comment.shared',
    ] as const
    // The tenant lock predates this transaction's membership insertion.
    // Re-read our revision after its access invalidation trigger.
    const author = await activeContext(tx, ctx)
    await publishPolicy(tx, author, project_id, policy.version, {
      bindings: [...policy.bindings, { role: 'viewer', subject }],
      grants: [
        ...policy.grants,
        ...commands.map((action) => ({ action, effect: 'ALLOW' as const, subject })),
        { action: 'issue.watch', effect: 'DENY', subject },
      ],
    })
  } else {
    // The delegated automation manager cannot grant any write permission.
    // The project administrator can explicitly grant the required actions.
    await tx
      .insertInto('project_members')
      .values({ tenant_id, user_id, project_id, role: 'viewer' })
      .execute()
  }
  await audit(tx, ctx, {
    target_type: 'project',
    target_id: project_id,
    subject_id: user_id,
    action: 'rule.agent.created',
  })
  return user_id
}

export async function requireRuleModules(tx: Tx, ctx: Context, graph: RuleDraft) {
  if (
    ['webhook.received', 'delivery.received'].includes(graph.trigger.event) ||
    graph.nodes.some((n) => n.kind === 'http')
  )
    await requireFeature(tx, ctx, 'INTEGRATIONS')
}
async function validateReferences(tx: Tx, ctx: Context, projects: string[], graph: RuleDraft) {
  await requireRuleModules(tx, ctx, graph)
  const { queries, fields } = checkGraph(graph.nodes)
  if (graph.trigger.event === 'schedule') queries.add(graph.trigger.jql)
  for (const query of queries) await prepareSearch(tx, ctx, query)
  if (fields.size) {
    const visible = await tx
      .selectFrom('custom_fields as f')
      .innerJoin('project_access as pa', 'pa.tenant_id', 'f.tenant_id')
      .where('pa.project_id', 'in', projects)
      .where('pa.user_id', '=', ctx.user_id)
      .where('f.id', 'in', [...fields])
      .where('f.active', '=', true)
      .where(sql<boolean>`(f.project_id is null or f.project_id=pa.project_id) and pa.roles && f.read_roles`)
      .select('f.id')
      .distinct()
      .execute()
    if (visible.length !== fields.size) invalid('nodes', 'FIELD_UNAVAILABLE')
  }
  for (const node of graph.nodes) {
    if ('user_id' in node && node.user_id) {
      const user = await tx
        .selectFrom('project_access')
        .select('user_id')
        .where('project_id', 'in', projects)
        .where('user_id', '=', node.user_id)
        .executeTakeFirst()
      if (!user) invalid('nodes', 'USER_UNAVAILABLE')
    } else if (node.kind === 'http') {
      for (const project of projects) await validateHttpAction(tx, ctx, node.connection_id, project)
    } else if (node.kind === 'create') {
      const chosen = node.project_id ? [node.project_id] : projects
      if (chosen.some((p) => !projects.includes(p))) invalid('project_id', 'OUT_OF_SCOPE')
      const type = await tx
        .selectFrom('scheme_bindings as b')
        .innerJoin('issue_types as t', 't.id', 'b.type_id')
        .select('b.type_id')
        .where('b.project_id', 'in', chosen)
        .where('b.type_id', '=', node.type_id)
        .where('t.active', '=', true)
        .where('b.active', '=', true)
        .where('t.level', '>=', 0)
        .executeTakeFirst()
      if (!type) invalid('type_id', 'UNAVAILABLE')
    } else if (node.kind === 'transition') {
      let arcs = tx
        .selectFrom('transitions as tr')
        .innerJoin('scheme_bindings as b', 'b.workflow_version_id', 'tr.workflow_version_id')
        .select('tr.id')
        .where('b.project_id', 'in', projects)
        .where('b.active', '=', true)
      arcs =
        'transition_id' in node
          ? arcs.where('tr.id', '=', node.transition_id)
          : arcs.where('tr.code', '=', node.transition_code)
      if (!(await arcs.executeTakeFirst())) invalid('transition_id', 'UNAVAILABLE')
      if (
        node.resolution_id &&
        !(await tx
          .selectFrom('resolutions')
          .select('id')
          .where('id', '=', node.resolution_id)
          .where('active', '=', true)
          .executeTakeFirst())
      )
        invalid('resolution_id', 'UNAVAILABLE')
    }
  }
}

async function revisionData(
  tx: Tx,
  ctx: Context,
  input: RuleDraft,
  projects: string[],
  previous?: RuleDetail,
) {
  const local = input.scope.kind === 'PROJECT'
  const record = input.actor_id
    ? await tx
        .selectFrom('rule_agents')
        .select('project_id')
        .where('user_id', '=', input.actor_id)
        .executeTakeFirst()
    : null
  const service =
    !input.actor_id ||
    (previous?.service_actor && input.actor_id === previous.actor_id) ||
    record?.project_id === projects[0]
  if (!local && (!input.scope_confirmed || service)) invalid('scope', 'CONFIRM_ACTOR_SCOPE')
  if (!service && input.actor_id !== ctx.user_id) requireManager(ctx)
  const actor_id = service ? await serviceActor(tx, ctx, projects[0]!) : input.actor_id!.toLowerCase()
  if (!service && record) invalid('actor_id', 'USE_SERVICE_ACTOR')
  const actor = await activeContext(tx, { ...ctx, user_id: actor_id })
  if (actor.role === 'guest' || actor.role === 'customer') invalid('actor_id', 'UNAVAILABLE')
  for (const id of projects) await requireProject(tx, actor, id)
  await validateReferences(tx, actor, projects, input)
  const definition: RuleRevision = {
    ...input,
    actor_id,
    service_actor: !!service,
    allow_chaining: input.allow_chaining ?? false,
  }
  return definition
}

async function saveRevision(tx: Tx, row: RuleRow, definition: RuleRevision, projects: string[]) {
  const entry = { tenant_id: row.tenant_id, rule_id: row.id, revision: row.revision }
  await tx
    .insertInto('rule_versions')
    .values({ ...entry, actor_id: definition.actor_id, definition })
    .execute()
  await tx
    .insertInto('rule_projects')
    .values(projects.map((project_id) => ({ ...entry, project_id })))
    .execute()
}
async function announce(
  tx: Tx,
  ctx: Context,
  row: RuleRow,
  definition: RuleRevision,
  event: string,
): Promise<RuleDetail> {
  const { id, owner_id, state, revision, version } = row
  const action = 'rule.' + event,
    changes = { revision, state }
  await audit(tx, ctx, {
    target_type: 'rule',
    target_id: id,
    subject_id: definition.actor_id,
    action,
    changes,
  })
  await emitEvent(tx, {
    tenant_id: ctx.tenant_id,
    actor_id: ctx.user_id,
    aggregate_type: 'rule',
    aggregate_id: id,
    aggregate_version: version,
    event_type: action,
    correlation_id: ctx.trace_id,
    payload: changes,
  })
  return { ...definition, id, owner_id, state, revision, version: Number(version) }
}
function current(tx: Tx, ctx: Context) {
  return tx
    .selectFrom('rules as r')
    .innerJoin('rule_versions as v', (j) =>
      j.onRef('v.rule_id', '=', 'r.id').onRef('v.revision', '=', 'r.revision'),
    )
    .$if(!manager(ctx), (q) => q.where('r.owner_id', '=', ctx.user_id))
    .select(['r.id', 'r.owner_id', 'r.state', 'r.revision', 'r.version', 'v.definition'])
}
type Current = {
  id: string
  owner_id: string
  state: RuleDetail['state']
  revision: number
  version: string
  definition: RuleRevision
}
function detail({ id, owner_id, state, revision, version, definition }: Current): RuleDetail {
  return { ...definition, id, owner_id, state, revision, version: Number(version) }
}
export async function projectIds(tx: Tx, rule_id: string, revision: number) {
  return (
    await tx
      .selectFrom('rule_projects')
      .select('project_id')
      .where('rule_id', '=', rule_id)
      .where('revision', '=', revision)
      .orderBy('project_id')
      .execute()
  ).map((p) => p.project_id)
}
export async function readRule(tx: Tx, ctx: Context, id: string, lock = false) {
  const query = current(tx, ctx).where('r.id', '=', id)
  const row = await (lock ? query.forUpdate('r') : query).executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  if (row.definition.scope.kind !== 'PROJECT') requireManager(ctx)
  for (const project of await projectIds(tx, id, row.revision))
    await requireProject(tx, ctx, project, 'automation.manage')
  return detail(row)
}
export async function listRules(tx: Tx, ctx: Context, secret: string, query: RuleQuery) {
  await requireProject(tx, ctx, query.project_id, 'automation.manage')
  const page = paging(ctx, secret, 'rules', query),
    after = page.position<string>()
  const rows = await current(tx, ctx)
    .innerJoin('rule_projects as p', (j) =>
      j.onRef('p.rule_id', '=', 'r.id').onRef('p.revision', '=', 'r.revision'),
    )
    .where('p.project_id', '=', query.project_id)
    .$if(!manager(ctx), (q) => q.where(sql<boolean>`v.definition#>>'{scope,kind}'='PROJECT'`))
    .where(
      sql<boolean>`not exists(
       select from public.rule_projects rp join public.projects pr on pr.id=rp.project_id
        left join public.project_access pa on pa.project_id=rp.project_id and pa.user_id=${ctx.user_id}::uuid
       where rp.tenant_id=r.tenant_id and rp.rule_id=r.id and rp.revision=r.revision and (
         pr.archived_at is not null or pa.role is null or pa.role='guest' or 'automation.manage'=any(pa.denies)
         or (pa.role<>'project_admin' and not ('automation.manage'=any(pa.allows)))
       ))`,
    )
    .$if(!!after, (q) => q.where('r.id', '>', after!))
    .orderBy('r.id')
    .limit(page.size + 1)
    .execute()
  return page.finish(rows.map(detail), (r) => r.id)
}
export async function createRule(tx: Tx, ctx: Context, input: RuleDraft) {
  await lockAccess(tx, ctx)
  const projects = await editableProjects(tx, ctx, input.scope)
  const definition = await revisionData(tx, ctx, input, projects)
  const row = await tx
    .insertInto('rules')
    .values({ tenant_id: ctx.tenant_id, owner_id: ctx.user_id })
    .returningAll()
    .executeTakeFirstOrThrow()
  await saveRevision(tx, row, definition, projects)
  return announce(tx, ctx, row, definition, 'created')
}

export async function updateRule(
  tx: Tx,
  ctx: Context,
  id: string,
  patch: Partial<RuleDraft>,
  version?: number,
) {
  await lockAccess(tx, ctx)
  const before = await readRule(tx, ctx, id, true)
  checkVersion(before.version, version)
  const { name, scope, actor_id, trigger, nodes, allow_chaining, scope_confirmed } = before
  const input = { name, scope, actor_id, trigger, nodes, allow_chaining, scope_confirmed, ...patch }
  const projects = await editableProjects(tx, ctx, input.scope)
  if (
    input.scope.kind !== 'PROJECT' &&
    (patch.scope ||
      patch.actor_id !== undefined ||
      projects.join() !== (await projectIds(tx, id, before.revision)).join()) &&
    !patch.scope_confirmed
  )
    invalid('scope', 'CONFIRM_ACTOR_SCOPE')
  const definition = await revisionData(tx, ctx, input, projects, before)
  const row = await tx
    .updateTable('rules')
    .set({
      version: version! + 1,
      state: 'DRAFT',
      revision: before.revision + 1,
      next_at: null,
      updated_at: new Date(),
    })
    .where('id', '=', id)
    .returningAll()
    .executeTakeFirstOrThrow()
  await saveRevision(tx, row, definition, projects)
  return announce(tx, ctx, row, definition, 'updated')
}

export async function setRuleState(
  tx: Tx,
  ctx: Context,
  id: string,
  enable: boolean,
  version?: number,
  now = new Date(),
) {
  const before = await readRule(tx, ctx, id, true)
  checkVersion(before.version, version)
  const { name, scope, actor_id, trigger, nodes, allow_chaining, service_actor, scope_confirmed } = before
  const definition = { name, scope, actor_id, trigger, nodes, allow_chaining, service_actor, scope_confirmed }
  if (enable) {
    const actor = await activeContext(tx, { ...ctx, user_id: actor_id })
    const projects = await projectIds(tx, id, before.revision)
    for (const project of projects) await requireProject(tx, actor, project)
    await validateReferences(tx, actor, projects, definition)
  }
  const next_at = enable && trigger.event === 'schedule' ? scheduleAt(trigger, now, true) : null
  const row = await tx
    .updateTable('rules')
    .set({ state: enable ? 'ENABLED' : 'DISABLED', version: version! + 1, next_at, updated_at: now })
    .where('id', '=', id)
    .returningAll()
    .executeTakeFirstOrThrow()
  return announce(tx, ctx, row, definition, enable ? 'published' : 'disabled')
}
