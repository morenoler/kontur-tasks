import type { Tx } from '../../db/src/index.js'
import {
  sandboxPackage,
  type SandboxOptions,
  type SandboxPackage,
  type SandboxInput,
  type SandboxPreview,
} from '../../contracts/src/sandbox.js'
import { projectRole } from '../../contracts/src/projects.js'
import { projectOrder, safeView } from '../../contracts/src/navigation.js'
import { delegatedRoles, type PolicyInput } from '../../contracts/src/policy.js'
import { graph, type WorkflowGraph, type WorkflowDraft } from '../../contracts/src/workflows.js'
import { requireManager, type Context } from './context.js'
import { Problem } from './errors.js'
import { getPolicy } from './policy.js'
import { canonicalJson } from './pagination.js'
import { requireProject } from './permissions.js'
import { activeGraph, availableStatuses, schemeScope } from './workflow-model.js'
import { systemField } from './workflow-fields.js'

export type SandboxRuntime = Pick<SandboxOptions, 'sandbox' | 'channel'>
export async function configurationAccess(tx: Tx, ctx: Context, id: string) {
  requireManager(ctx)
  return requireProject(tx, ctx, id, 'project.configure')
}

export async function targetConfiguration(tx: Tx, ctx: Context, id: string) {
  await configurationAccess(tx, ctx, id)
  const project = await tx
    .selectFrom('projects')
    .select(['id', 'version', 'scheme_id', 'management_mode', 'kind', 'settings'])
    .where('id', '=', id)
    .executeTakeFirstOrThrow()
  const scope = await schemeScope(
    tx,
    ctx,
    project.scheme_id,
    project.management_mode === 'COMPANY' ? project.id : undefined,
  )
  // Общая схема при переносе получает локальную копию. Соседние проекты
  // не входят в область операции, даже если автор администрирует их все.
  if (scope.targets.length !== 1 || scope.targets[0] !== project.id) throw new Problem('CONFLICT')
  const workflow = await activeGraph(tx, scope)
  const statuses = await availableStatuses(tx)
  const policy = await getPolicy(tx, ctx, id)
  const navigation = {
    tabs: projectOrder(project.settings.tabs),
    start_view: safeView(project.settings.start_view),
  }
  return { project, scope, workflow, statuses, policy, navigation }
}
export type Configuration = Awaited<ReturnType<typeof targetConfiguration>>

export async function sandboxOptions(
  tx: Tx,
  ctx: Context,
  id: string,
  runtime: SandboxRuntime,
): Promise<SandboxOptions> {
  const { workflow, statuses } = await targetConfiguration(tx, ctx, id)
  const resolutions = await tx
    .selectFrom('resolutions')
    .select(['id', 'code', 'name', 'name_en'])
    .where('active', '=', true)
    .orderBy('position')
    .orderBy('id')
    .execute()
  return {
    ...runtime,
    project_id: id,
    roles: [...projectRole.options],
    statuses,
    resolutions,
    active_status_ids: workflow.states.map((s) => s.status_id),
  }
}

type PackageArc = SandboxPackage['workflow']['transitions'][number]
type Exclusion = SandboxPackage['exclusions'][number]
type Role = SandboxPackage['roles'][number]
function portableGraph(target: Configuration, exclusions: Set<Exclusion>, roles: Set<Role>) {
  const codes = new Map(target.statuses.map((s) => [s.id, s.code]))
  const lookup = (id: string) => {
    const code = codes.get(id)
    if (!code) throw new Problem('CONFLICT')
    return code
  }
  const states = target.workflow.states.map((s) => {
    if (s.approval) exclusions.add('APPROVALS')
    return { code: lookup(s.status_id), initial: s.initial, column: s.column }
  })
  const transitions = target.workflow.transitions.map((arc) => {
    const conditions: PackageArc['conditions'] = []
    const actions: PackageArc['actions'] = []
    for (const test of arc.conditions.all) {
      if (test.op === 'has_field') {
        if (systemField(test.field)) conditions.push({ op: 'has_field', field: test.field })
        else exclusions.add('CUSTOM_FIELDS')
      } else {
        if (test.op === 'role') roles.add(test.role)
        conditions.push(test)
      }
    }
    for (const action of arc.actions.items) {
      if (action.op === 'set') exclusions.add('CUSTOM_FIELDS')
      else actions.push(action)
    }
    if (arc.form.fields?.length) exclusions.add('CUSTOM_FIELDS')
    return {
      code: arc.code,
      from: lookup(arc.from_status_id),
      to: lookup(arc.to_status_id),
      resolution_required: !!arc.form.resolution_id?.required,
      conditions,
      actions,
    }
  })
  return { states, transitions }
}

export function portableConfiguration(target: Configuration, runtime: SandboxRuntime): SandboxPackage {
  const exclusions = new Set<Exclusion>(['IDENTITIES', 'CONNECTIONS', 'ISSUES', 'TRANSITION_NAMES'])
  const roles = new Set<Role>(delegatedRoles)
  const grants: SandboxPackage['grants'] = []
  for (const grant of target.policy.grants) {
    if (!('role' in grant.subject)) continue
    roles.add(grant.subject.role)
    grants.push({ role: grant.subject.role, action: grant.action, effect: grant.effect })
  }
  const workflow = portableGraph(target, exclusions, roles)
  return sandboxPackage.parse({
    format: 1,
    source_channel: runtime.channel,
    source_sandbox: runtime.sandbox,
    project_kind: target.project.kind,
    navigation: target.navigation,
    workflow,
    roles: [...roles],
    grants,
    exclusions: [...exclusions],
  })
}

type Diagnostics = Pick<SandboxPreview, 'errors' | 'warnings' | 'changes' | 'missing'>
function mapping<T extends string, U extends string>(
  result: Diagnostics,
  field: string,
  source: T[],
  target: U[],
  pairs: [T, U][],
) {
  const map = new Map(pairs)
  if (
    new Set(source).size !== source.length ||
    pairs.length !== map.size ||
    new Set(map.values()).size !== map.size
  )
    result.errors.push({ field, code: 'DUPLICATE' })
  if (pairs.some(([key, value]) => !source.includes(key) || !target.includes(value)))
    result.errors.push({ field, code: 'INVALID_MAPPING' })
  if (source.some((s) => !map.has(s))) result.errors.push({ field, code: 'MAPPING_REQUIRED' })
  return map
}

function materializeGraph(
  target: Configuration,
  input: SandboxInput,
  result: Diagnostics,
  states: Map<string, string>,
  roles: Map<Role, Role>,
) {
  const source = input.package.workflow
  const positions = new Map(target.workflow.transitions.map((t) => [t.from_status_id + ':' + t.code, t]))
  const graphStates = source.states.map(({ code, initial, column }) => ({
    status_id: states.get(code)!,
    initial,
    column,
  }))
  const transitions: WorkflowGraph['transitions'] = []
  let fallback = false
  for (const [index, arc] of source.transitions.entries()) {
    const from_status_id = states.get(arc.from),
      to_status_id = states.get(arc.to)
    if (!from_status_id || !to_status_id) {
      result.errors.push({ field: 'transitions.' + index, code: 'UNKNOWN_STATE' })
      continue
    }
    const current = positions.get(from_status_id + ':' + arc.code)
    if (!current) fallback = true
    const all = arc.conditions.map((test) => {
      if (test.op !== 'role') return test
      const role = roles.get(test.role)
      if (!role) result.errors.push({ field: 'transitions.' + index, code: 'UNKNOWN_ROLE' })
      return { op: 'role' as const, role: role ?? test.role }
    })
    transitions.push({
      code: arc.code,
      from_status_id,
      to_status_id,
      name: current?.name ?? arc.code,
      name_en: current?.name_en ?? arc.code,
      conditions: { version: 1, all },
      actions: { version: 1, items: arc.actions },
      form: arc.resolution_required ? { resolution_id: { required: true } } : {},
    })
  }
  if (fallback) result.warnings.push('TRANSITION_CODES')
  const parsed = graph.safeParse({ states: graphStates, transitions })
  if (!parsed.success) result.errors.push({ field: 'workflow', code: 'INVALID_GRAPH' })
  return parsed.data ?? target.workflow
}

function rolePolicy(
  target: Configuration,
  input: SandboxInput,
  result: Diagnostics,
  roles: Map<Role, Role>,
): PolicyInput {
  const { bindings, grants } = target.policy
  const selected = new Set(roles.values())
  const personal = grants.filter((g) => !('role' in g.subject))
  const untouched = grants.filter((g) => 'role' in g.subject && !selected.has(g.subject.role))
  if (bindings.length || personal.length) result.warnings.push('KEEP_LOCAL_IDENTITIES')
  const mapped: PolicyInput['grants'] = []
  for (const [index, { role: source, action, effect }] of input.package.grants.entries()) {
    const role = roles.get(source)
    if (!role) result.errors.push({ field: 'grants.' + index, code: 'UNKNOWN_ROLE' })
    else mapped.push({ subject: { role }, action, effect })
  }
  const original = grants.filter((g) => 'role' in g.subject && selected.has(g.subject.role))
  result.changes.roles = canonicalJson(original) !== canonicalJson(mapped)
  if (result.changes.roles) result.warnings.push('REPLACE_ROLE_GRANTS')
  return { bindings, grants: [...personal, ...untouched, ...mapped] }
}

export function buildTransfer(target: Configuration, input: SandboxInput, runtime: SandboxRuntime) {
  const result: Diagnostics = {
    changes: { roles: false, workflow: false, navigation: false },
    errors: [],
    warnings: [],
    missing: [],
  }
  const source = input.package
  if (source.source_channel === 'preview' && runtime.channel === 'stable')
    result.warnings.push('SOURCE_PREVIEW')
  if (source.project_kind !== target.project.kind)
    result.errors.push({ field: 'project_kind', code: 'PROJECT_KIND' })
  for (const reason of ['APPROVALS', 'CUSTOM_FIELDS'] as const) {
    if (source.exclusions.includes(reason))
      result.errors.push({ field: 'workflow', code: 'UNSUPPORTED_' + reason })
  }
  result.changes.navigation = canonicalJson(source.navigation) !== canonicalJson(target.navigation)
  const states = mapping(
    result,
    'status_map',
    source.workflow.states.map((s) => s.code),
    target.statuses.map((s) => s.id),
    input.status_map.map((s) => [s.code, s.status_id.toLowerCase()]),
  )
  const roles = mapping(
    result,
    'role_map',
    source.roles,
    [...projectRole.options],
    input.role_map.map((m) => [m.from, m.to]),
  )
  const policy = rolePolicy(target, input, result, roles)
  const mapped = result.errors.length
    ? target.workflow
    : materializeGraph(target, input, result, states, roles)
  result.changes.workflow = canonicalJson(mapped) !== canonicalJson(target.workflow)
  if (result.changes.workflow) {
    if (target.scope.local_only) result.warnings.push('LOCAL_COPY')
    const local = portableConfiguration(target, runtime)
    if (local.exclusions.includes('APPROVALS') || local.exclusions.includes('CUSTOM_FIELDS'))
      result.errors.push({ field: 'workflow', code: 'TARGET_LOCAL_RULES' })
  }
  const draft: WorkflowDraft = {
    id: target.scope.base_id,
    scheme_id: target.scope.id,
    version: 1,
    state: 'DRAFT',
    project_id: target.scope.local_only ? target.project.id : null,
    base_revision: target.scope.revision,
    graph: mapped,
    replacements: input.replacements ?? [],
  }
  return { result, draft, policy }
}
