import { createHmac } from 'node:crypto'
import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { ConvertInput, ConvertOptions, ConvertPreview } from '../../contracts/src/issues.js'
import type { FieldValue } from '../../contracts/src/fields.js'
import type { IssueDetail, Status } from '../../contracts/src/types.js'
import { lockAccess, invalidateAccess } from './access.js'
import { gate, startApprovals } from './approval-rounds.js'
import { audit } from './audit.js'
import type { Context } from './context.js'
import { invalid, Problem } from './errors.js'
import { checkIssueRelocation } from './issue-relocation.js'
import { getIssue } from './issue-read.js'
import { fieldRules, saveCustom, validateCustom, type FieldRule } from './issue-fields.js'
import { lockIssue, recordIssueChange, resolveType, validateParent } from './issues.js'
import { notifyAssignment } from './notifications.js'
import { canonicalJson } from './pagination.js'
import { conversionPlacement, confirmPlacement } from './sprint-conversion.js'
import { canAssign, requireIssue } from './permissions.js'

async function destination(tx: Tx, ctx: Context, id: string, type_id: string) {
  await requireIssue(tx, ctx, id, 'issue.edit')
  const issue = await getIssue(tx, ctx, { id })
  if (issue.type_id === type_id) invalid('type_id', 'UNCHANGED')
  const type = await resolveType(tx, issue.project_id, type_id)
  await checkIssueRelocation(tx, ctx, issue, { project_id: issue.project_id, type_id, level: type.level })
  // A change of type is never a shortcut around transitions, completion
  // requirements or approval gates. Keep the status when it still exists.
  const states = await sql<Status>`SELECT s.id,s.name,s.name_en,s.code,s.category
     FROM public.statuses s WHERE s.tenant_id=${ctx.tenant_id}::uuid AND s.active AND
       (s.id=${type.initial_status_id}::uuid OR EXISTS(SELECT FROM public.transitions tr
        WHERE tr.tenant_id=s.tenant_id AND tr.workflow_version_id=${type.workflow_version_id}::uuid
        AND s.id IN (tr.from_status_id,tr.to_status_id)))
     ORDER BY s.position,s.id`.execute(tx)
  const keep = states.rows.find((s) => s.id === issue.status_id)
  const statuses = keep ? [keep] : states.rows.filter((s) => s.category === issue.status.category)
  if (!statuses.length) invalid('status_id', 'NO_EQUIVALENT_STATUS')
  const children = await tx
    .selectFrom('issues as child')
    .innerJoin('issue_types as t', 't.id', 'child.type_id')
    .select('child.id')
    .where('child.parent_id', '=', id)
    .where('child.deleted_at', 'is', null)
    .where(
      sql<boolean>`(${type.level}::integer<=t.level OR NOT (${type.level}::integer=ANY(t.parent_levels)))`,
    )
    .executeTakeFirst()
  if (children) invalid('type_id', 'INCOMPATIBLE_CHILDREN')
  const scope = { project_id: issue.project_id, type_id, issue_id: id }
  // Include required creation inputs and editable target fields. Never erase
  // a stored value or overwrite it with a default when a screen is hidden.
  const create = await fieldRules(tx, ctx, scope, 'CREATE')
  const stored = await fieldRules(tx, ctx, scope, 'CREATE', false)
  const edit = await fieldRules(tx, ctx, scope, 'EDIT')
  const byId = new Map<string, FieldRule>(stored.map((r) => [r.id, r]))
  for (const row of edit) byId.set(row.id, { ...row, required: row.required || !!byId.get(row.id)?.required })
  const rules = [...byId.values()]
  const defaults: Record<string, FieldValue> = {}
  for (const r of create) if (r.value !== null) defaults[r.id] = r.value
  const fields = rules.flatMap(({ readable, ...r }) =>
    readable ? [{ ...r, value: r.value ?? defaults[r.id] ?? null }] : [],
  )
  const options: ConvertOptions = {
    type_id,
    workflow_version_id: type.workflow_version_id,
    issue_version: issue.version,
    statuses,
    fields,
  }
  return { scope, options, issue, type, rules, defaults }
}

export async function conversionOptions(tx: Tx, ctx: Context, id: string, type: string) {
  return (await destination(tx, ctx, id, type)).options
}
function effectiveLevel(issue: IssueDetail, target: number, parentLevel: string | null | undefined) {
  const inherited = target === -1
  const security_level_id = inherited ? null : issue.security_level_id
  const effective = inherited ? (parentLevel ?? null) : security_level_id
  return { security_level_id, effective, changes_security: effective !== issue.security_level_id }
}

async function plan(tx: Tx, ctx: Context, secret: string, id: string, request: ConvertInput) {
  const { scope, issue, type, options, rules, defaults } = await destination(tx, ctx, id, request.type_id)
  const { type_id, fields = {} } = request
  const parent_id =
    request.parent_id !== undefined
      ? request.parent_id
      : issue.type.level === type.level
        ? issue.parent_id
        : null
  const parentLevel = await validateParent(tx, ctx, issue.project_id, type, parent_id, id)
  const { security_level_id, effective, changes_security } = effectiveLevel(issue, type.level, parentLevel)
  const status_id = request.status_id ?? options.statuses.find((s) => s.id === issue.status_id)?.id
  if (!status_id || !options.statuses.some((s) => s.id === status_id)) invalid('status_id', 'UNAVAILABLE')
  if (status_id !== issue.status_id && !issue.permissions.includes('issue.transition'))
    throw new Problem('FORBIDDEN')
  if (changes_security && !issue.permissions.includes('issue.set_security')) throw new Problem('FORBIDDEN')
  const assignee_id = fields.assignee_id === undefined ? issue.assignee_id : fields.assignee_id
  if (assignee_id !== issue.assignee_id && !issue.permissions.includes('issue.assign'))
    throw new Problem('FORBIDDEN')
  if (assignee_id && !(await canAssign(tx, ctx, issue.project_id, assignee_id, effective)))
    invalid('assignee_id', 'NOT_ASSIGNABLE')
  const source = await tx
    .selectFrom('issues')
    .select(['id', 'status_id', 'workflow_version_id'])
    .where('id', '=', id)
    .executeTakeFirstOrThrow()
  if (
    (source.workflow_version_id !== type.workflow_version_id ||
      status_id !== issue.status_id ||
      changes_security) &&
    (await gate(tx, source))?.approval_id
  )
    throw new Problem('CONFLICT')
  const custom = await validateCustom(tx, ctx, scope, 'EDIT', fields.custom_fields, [], rules, defaults)
  const visible = new Set(
    (await fieldRules(tx, ctx, scope, 'VIEW')).filter((r) => r.readable).map((r) => r.id),
  )
  const hidden_fields = issue.custom_fields
    .filter((r) => r.value !== null && !visible.has(r.id))
    .map((r) => r.name)
  const detached = !!issue.parent_id && parent_id !== issue.parent_id
  const placement = await conversionPlacement(tx, ctx, issue, type.level, parent_id)
  const needs =
    placement.actions.length > 0 ||
    changes_security ||
    detached ||
    hidden_fields.length > 0 ||
    status_id !== issue.status_id ||
    (!!issue.assignee_id && assignee_id !== issue.assignee_id) ||
    Object.keys(custom.before).some((k) => custom.before[k] !== null)
  const summary = {
    issue_version: issue.version,
    type_id,
    status_id,
    parent_id,
    changes_security,
    hidden_fields,
    requires_confirmation: needs,
    sprint_actions: placement.actions,
  }
  const receipt = {
    operation: 'issue.convert',
    tenant: ctx.tenant_id,
    actor: ctx.user_id,
    revision: ctx.access_revision,
    id,
    summary,
    placement,
    options,
    effective,
    assignee_id,
    custom: custom.after,
  }
  const confirmation = createHmac('sha256', secret).update(canonicalJson(receipt)).digest('hex')
  const preview: ConvertPreview = { ...summary, confirmation }
  return {
    preview,
    placement,
    issue,
    custom,
    values: {
      type_id,
      parent_id,
      security_level_id,
      workflow_version_id: type.workflow_version_id,
      status_id,
      assignee_id,
    },
  }
}
export async function previewConversion(
  tx: Tx,
  ctx: Context,
  secret: string,
  id: string,
  input: ConvertInput,
) {
  return (await plan(tx, ctx, secret, id, input)).preview
}

export async function convert(
  tx: Tx,
  ctx: Context,
  secret: string,
  id: string,
  input: ConvertInput,
  version?: number,
) {
  // Lock the authorization graph and whole project in the same order as
  // reparenting and scheme migration. Rebuild the preview inside that lock.
  await lockAccess(tx, ctx)
  const { row } = await lockIssue(tx, ctx, id, 'issue.edit', version, true)
  const { preview, placement, issue, custom, values } = await plan(tx, ctx, secret, id, input)
  if (
    (preview.requires_confirmation || input.confirmation !== undefined) &&
    preview.confirmation !== input.confirmation
  )
    throw new Problem('CONFLICT')
  const schedule = await confirmPlacement(tx, ctx, id, placement, input.sprint_placement)
  const before: Record<string, unknown> = { ...custom.before },
    after: Record<string, unknown> = { ...custom.after }
  for (const key of Object.keys(values) as (keyof typeof values)[]) {
    if (row[key] !== values[key]) {
      before[key] = row[key]
      after[key] = values[key]
    }
  }
  const updated = await tx
    .updateTable('issues')
    .set({ ...values, version: sql<string>`version+1`, updated_at: sql<Date>`clock_timestamp()` })
    .where('id', '=', id)
    .returning(['id', 'version'])
    .executeTakeFirstOrThrow()
  await saveCustom(tx, ctx, id, custom.values)
  await schedule()
  await startApprovals(tx, ctx, { issue: id })
  const event = await recordIssueChange(tx, ctx, updated, 'issue.converted', before, after, {
    type_id: values.type_id,
    previous_type_id: issue.type_id,
  })
  if (values.assignee_id && values.assignee_id !== row.assignee_id)
    await notifyAssignment(tx, ctx, id, event, values.assignee_id)
  await invalidateAccess(tx, ctx)
  await audit(tx, ctx, {
    action: 'issue.converted',
    target_type: 'issue',
    target_id: id,
    changes: {
      from: issue.type_id,
      to: values.type_id,
      changes_security: preview.changes_security,
      confirmed: preview.requires_confirmation,
    },
  })
  return getIssue(tx, ctx, { id })
}
