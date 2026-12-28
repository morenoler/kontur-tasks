import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { Instruction, RuleRevision } from '../../db/src/rules-schema.js'
import type { IssueDetail } from '../../contracts/src/types.js'
import type { RuleCondition, RuleNode, RuleStep, RuleTarget } from '../../contracts/src/rules.js'
import { issuePatch } from '../../contracts/src/issues.js'
import { activeContext, type Context } from './context.js'
import { notifyFromRule } from './channels.js'
import { requireFeature } from './features.js'
import { createComment } from './comments.js'
import { invalid, Problem } from './errors.js'
import { emitEvent } from './events.js'
import { enqueueHttpAction, httpActionStatus, validateHttpAction } from './integration-actions.js'
import { getIssue } from './issue-read.js'
import { createIssue, editIssue } from './issues.js'
import { issueVisible, requireIssue, requireProject } from './permissions.js'
import { compareField, customKey, fieldValue, renderText, type Variables } from './rule-model.js'
import { selectedIssues } from './search.js'
import { assertPublication, RuleSources } from './rule-message.js'
import { listTransitions, transitionIssue } from './transitions.js'

export class RuleLimit extends Error {}
export type Execution = {
  tx: Tx
  actor: Context
  definition: RuleRevision
  projects: string[]
  now: Date
  project_id: string | null
  event_id: string | null
  preview?: Context
}
export type Attempt = { id: string; delivery_id: string | null; retry: boolean }
export type Outcome = {
  detail: string
  state: RuleStep['state']
  outgoing: Instruction[]
  command: boolean
  delivery_id?: string
}

function variables(issue: IssueDetail | null): Variables {
  if (!issue) return {}
  // The reader has already removed inaccessible custom fields and links.
  return {
    ...issue,
    assignee: issue.assignee?.name ?? null,
    ...Object.fromEntries(issue.custom_fields.map((f) => ['cf_' + f.id, f.value])),
  }
}
async function visibleTo(tx: Tx, viewer: Context, issue: IssueDetail): Promise<IssueDetail> {
  const view = await getIssue(tx, viewer, { id: issue.id })
  const fields = new Set(view.custom_fields.map((f) => f.id))
  const children = new Set(view.children.map((c) => c.id))
  const links = new Set(view.links.map((link) => link.id))
  return {
    ...issue,
    custom_fields: issue.custom_fields.filter((f) => fields.has(f.id)),
    children: issue.children.filter((c) => children.has(c.id)),
    links: issue.links.filter((link) => links.has(link.id)),
  }
}
async function inspect(input: Execution, id: string | null) {
  if (!id) return null
  const { tx, actor, projects, preview } = input
  const issue = await getIssue(tx, actor, { id })
  if (issue.archived_at || !projects.includes(issue.project_id)) throw new Problem('NOT_FOUND')
  return preview && preview.user_id !== actor.user_id ? visibleTo(tx, preview, issue) : issue
}
async function related(input: Execution, issue: IssueDetail, target: RuleTarget) {
  const ids =
    target === 'PARENT'
      ? issue.parent
        ? [issue.parent.id]
        : []
      : target === 'CHILDREN'
        ? issue.children.map((c) => c.id)
        : issue.links.map((l) => l.issue.id)
  if (!ids.length) return []
  const { actor, tx, projects, preview } = input
  const rows = await tx
    .selectFrom('issues as i')
    .select('i.id')
    .where(sql<boolean>`i.id=any(${ids}::uuid[]) and i.project_id=any(${projects}::uuid[])`)
    .where(issueVisible(actor))
    .$if(!!preview, (q) => q.where(issueVisible(preview!)))
    .orderBy('i.id')
    .limit(101)
    .execute()
  if (rows.length > 100) throw new RuleLimit()
  return rows.map((row) => row.id)
}
async function matches(input: Execution, issue: IssueDetail, condition: RuleCondition): Promise<boolean> {
  const { tx, actor, now } = input
  if ('items' in condition) {
    if (condition.kind === 'not') return !(await matches(input, issue, condition.items[0]!))
    const any = condition.kind === 'or'
    for (const child of condition.items) if ((await matches(input, issue, child)) === any) return any
    return !any
  }
  if (condition.kind === 'field')
    return compareField(fieldValue(variables(issue), condition.field), condition.operator, condition.value)
  if (condition.kind === 'role') {
    const id =
      condition.subject === 'ACTOR'
        ? actor.user_id
        : condition.subject === 'REPORTER'
          ? issue.reporter_id
          : issue.assignee_id
    if (!id) return false
    const grant = await tx
      .selectFrom('project_access')
      .select('roles')
      .where('project_id', '=', issue.project_id)
      .where('user_id', '=', id)
      .executeTakeFirst()
    return !!grant?.roles.includes(condition.role)
  }
  const ids = condition.kind === 'jql' ? [issue.id] : await related(input, issue, condition.target)
  if (!ids.length) return false
  const query = await selectedIssues(tx, actor, condition.jql, now.toISOString())
  const result = await sql`select from (${query}) as candidates where id=any(${ids}::uuid[]) limit 1`.execute(
    tx,
  )
  return result.rows.length > 0
}

export function codeFor(error: unknown) {
  if (error instanceof RuleLimit) return 'LIMIT_EXCEEDED'
  if (error instanceof Problem) return error.errors?.[0]?.code ?? error.code
  if (error instanceof RangeError) return 'INVALID_DATE'
  // Unexpected failures cannot be exposed in a rule log. Let the caller
  // roll back and apply the worker retry policy for transient DB failures.
  throw error
}

async function external(
  input: Execution,
  attempt: Attempt,
  issue: IssueDetail | null,
  project_id: string,
  node: Extract<RuleNode, { kind: 'http' }>,
  message: string,
) {
  const { tx, actor, preview } = input
  await requireFeature(tx, actor, 'INTEGRATIONS')
  const connection_id = node.connection_id,
    issue_id = issue?.id
  if (preview) {
    await validateHttpAction(tx, actor, connection_id, project_id, issue_id)
    return { state: 'SUCCEEDED' as const, detail: 'HTTP_READY' }
  }
  if (attempt.delivery_id) {
    const status = await httpActionStatus(tx, actor, attempt.delivery_id)
    if (status.state !== 'FAILED' || !attempt.retry) {
      const state = status.state === 'PENDING' ? ('WAITING' as const) : status.state
      return { state, detail: status.error_code ?? 'HTTP_' + state, delivery_id: attempt.delivery_id }
    }
  }
  const action = await enqueueHttpAction(tx, actor, {
    action_id: attempt.id,
    project_id,
    connection_id,
    issue_id,
    body: { message },
  })
  return { state: 'WAITING' as const, detail: 'HTTP_WAITING', delivery_id: action.delivery_id }
}

export async function executeStep(
  input: Execution,
  frame: Instruction,
  node: RuleNode,
  attempt: Attempt,
): Promise<Outcome> {
  const { tx, actor, projects } = input
  const issue = await inspect(input, frame.issue_id)
  const root = frame.root_id === frame.issue_id ? issue : await inspect(input, frame.root_id)
  const project = issue?.project_id ?? input.project_id
  if (!project || !projects.includes(project)) throw new Problem('NOT_FOUND')
  if (!issue) await requireProject(tx, actor, project)
  const sources = new RuleSources()
  const fill = (text: string, target = issue, source = root) =>
    renderText(text, variables(target), variables(source), (kind, field) =>
      sources.read(kind === 'issue' ? target : source, field),
    )
  const next = (node: string | null): Instruction[] => (node ? [{ ...frame, node }] : [])
  if (node.kind === 'condition') {
    if (!issue) invalid('issue_id', 'REQUIRED')
    const result = await matches(
      input,
      issue,
      'jql' in node ? { kind: 'jql', jql: node.jql } : node.condition,
    )
    return {
      command: false,
      state: result || node.no ? 'SUCCEEDED' : 'SKIPPED',
      detail: result ? 'MATCH' : 'NO_MATCH',
      outgoing: next(result ? node.yes : node.no),
    }
  }
  const outgoing = next(node.next)
  if (node.kind === 'branch') {
    if (!issue) invalid('issue_id', 'REQUIRED')
    const ids = await related(input, issue, node.target)
    return {
      command: false,
      state: ids.length ? 'SUCCEEDED' : 'SKIPPED',
      detail: ids.length ? 'BRANCH' : 'EMPTY_BRANCH',
      outgoing: [...ids.map((issue_id) => ({ ...frame, issue_id, node: node.start })), ...outgoing],
    }
  }
  const action = (detail: string): Outcome => ({ state: 'SUCCEEDED', detail, outgoing, command: true })
  if (node.kind === 'create') {
    const destination = node.project_id ?? project
    if (!projects.includes(destination)) throw new Problem('FORBIDDEN')
    const created = await createIssue(tx, actor, destination, {
      type_id: node.type_id,
      summary: fill(node.summary),
    })
    await assertPublication(tx, actor, created.id, sources)
    return action('CREATE_ISSUE')
  }
  if (node.kind === 'http')
    return {
      ...(await external(input, attempt, issue, project, node, fill(node.body))),
      command: true,
      outgoing,
    }
  if (!issue) invalid('issue_id', 'REQUIRED')
  const { id, version } = issue
  switch (node.kind) {
    case 'edit': {
      const value = typeof node.value === 'string' ? fill(node.value) : node.value
      const request = customKey(node.field)
        ? { custom_fields: { [node.field.slice(3)]: value } }
        : { [node.field]: value }
      const parsed = issuePatch.safeParse(request)
      if (!parsed.success) invalid('field', 'TYPE_MISMATCH')
      await assertPublication(tx, actor, id, sources)
      await editIssue(tx, actor, id, parsed.data, version)
      return action('EDIT_FIELD')
    }
    case 'assign':
      await editIssue(tx, actor, id, { assignee_id: node.user_id }, version)
      return action(node.user_id ? 'ASSIGN' : 'UNASSIGN')
    case 'comment': {
      const body = fill(node.body)
      await assertPublication(tx, actor, id, sources, node.visibility === 'INTERNAL')
      await createComment(tx, actor, id, { visibility: node.visibility, body })
      return action('ADD_COMMENT')
    }
    case 'transition': {
      const available = await listTransitions(tx, actor, id)
      const transition = available.data.find((t) =>
        'transition_id' in node ? t.id === node.transition_id : t.code === node.transition_code,
      )
      if (!transition) throw new Problem('WORKFLOW_CHANGED')
      await transitionIssue(
        tx,
        actor,
        id,
        { transition_id: transition.id, fields: { resolution_id: node.resolution_id } },
        version,
      )
      return action('TRANSITION')
    }
    case 'notify': {
      const recipient = node.user_id ?? issue.assignee_id
      if (!recipient) invalid('user_id', 'NO_RECIPIENT')
      // The recipient must be able to read both the target and the source of
      // any branch variables. Do not copy restricted values to a wider inbox.
      const who = { tenant_id: actor.tenant_id, user_id: recipient }
      await requireIssue(tx, who, id)
      if (root && root.id !== id) await requireIssue(tx, who, root.id)
      let message: string
      if (actor.user_id !== recipient && node.body.includes('{{')) {
        const recipientContext = await activeContext(tx, { ...who, trace_id: actor.trace_id })
        const target = await visibleTo(tx, recipientContext, issue)
        const source = root && root.id !== id ? await visibleTo(tx, recipientContext, root) : target
        message = fill(node.body, target, source)
      } else message = fill(node.body)
      sources.read(root)
      const event = await emitEvent(tx, {
        tenant_id: actor.tenant_id,
        actor_id: actor.user_id,
        aggregate_type: 'rule_step',
        aggregate_id: attempt.id,
        aggregate_version: 1,
        event_type: 'rule.notified',
        correlation_id: actor.trace_id,
        causation_id: input.event_id,
        payload: { issue_id: id, rule_sources: sources.entries() },
      })
      await notifyFromRule(tx, actor, id, recipient, message, event)
      return action('NOTIFY')
    }
  }
}
