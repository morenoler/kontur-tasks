import type { RuleCondition, RuleDetail, RuleDraft, RuleNode } from '../../../packages/contracts/src/rules.js'

export const kinds = [
  'condition',
  'branch',
  'assign',
  'comment',
  'notify',
  'create',
  'edit',
  'transition',
  'http',
] as const
export const events = [
  'manual',
  'issue.created',
  'issue.updated',
  'issue.transitioned',
  'comment.created',
  'release.published',
  'delivery.received',
  'schedule',
  'webhook.received',
] as const
export type Part = 'yes' | 'no' | 'start' | 'next'
export type Placement = { from: string | null; port: Part }
export type Step = Placement & { id: string; depth: number; reference: boolean }
export const ports = (node: RuleNode): Part[] =>
  node.kind === 'condition' ? ['yes', 'no'] : node.kind === 'branch' ? ['start', 'next'] : ['next']
export function target(node: RuleNode, part: Part): string | null {
  if (node.kind === 'condition') return part === 'yes' ? node.yes : part === 'no' ? node.no : null
  return part === 'next' ? node.next : node.kind === 'branch' && part === 'start' ? node.start || null : null
}

type Issue = 'emptyGraph' | 'invalidGraph' | 'tooMany' | 'tooDeep' | 'incompleteBranch'
/** Emit each node once. A second edge to a shared subtree is a link, never a cloned action. */
export function analyse(nodes: RuleNode[]): { rows: Step[]; error?: Issue } {
  const rows: Step[] = []
  if (!nodes.length) return { rows, error: 'emptyGraph' }
  if (nodes.length > 50) return { rows, error: 'tooMany' }
  const map = new Map(nodes.map((n) => [n.id, n]))
  const heights = new Map<string, number>(),
    path = new Set<string>()
  let error: Issue | undefined = map.size === nodes.length ? undefined : 'invalidGraph'
  const visit = (id: string, depth: number, from: string | null, port: Part): number => {
    const node = map.get(id)
    if (!node || path.has(id)) {
      error = 'invalidGraph'
      return 0
    }
    const height = heights.get(id)
    rows.push({ id, depth, from, port, reference: height !== undefined })
    if (height !== undefined) return height
    path.add(id)
    let extent = 0
    for (const slot of ports(node)) {
      const child = target(node, slot)
      if (!child) {
        if (slot === 'start' && !error) error = 'incompleteBranch'
        continue
      }
      const offset = slot === 'next' ? 0 : 1
      extent = Math.max(extent, offset + visit(child, depth + offset, id, slot))
    }
    heights.set(id, extent)
    path.delete(id)
    return extent
  }
  const depth = visit(nodes[0]!.id, 0, null, 'next')
  if (map.size !== heights.size) error = 'invalidGraph'
  if (!error && depth > 5) error = 'tooDeep'
  return { rows, error }
}
function reorder(nodes: RuleNode[], first?: string | null): RuleNode[] {
  if (!first) return []
  const head = nodes.find((n) => n.id === first)
  if (!head) return []
  const map = new Map(nodes.map((node) => [node.id, node]))
  return analyse([head, ...nodes.filter((n) => n.id !== first)])
    .rows.filter((row) => !row.reference)
    .map((row) => map.get(row.id)!)
}
const connect = (node: RuleNode, port: Part, value: string | null): RuleNode => ({
  ...node,
  [port]: port === 'start' ? (value ?? '') : value,
})
function redirect(node: RuleNode, from: string, to: string | null) {
  return ports(node).reduce((n, p) => (target(n, p) === from ? connect(n, p, to) : n), node)
}
export function insertNode(nodes: RuleNode[], from: string | null, port: Part, added: RuleNode) {
  const source = nodes.find((n) => n.id === from)
  if (
    nodes.length >= 50 ||
    nodes.some((n) => n.id === added.id) ||
    (from !== null && (!source || !ports(source).includes(port)))
  )
    return nodes
  const old = source ? target(source, port) : (nodes[0]?.id ?? null)
  const next = connect(added, added.kind === 'condition' ? 'yes' : 'next', old)
  const updated = nodes.map((n) => (n === source ? connect(n, port, next.id) : n))
  return reorder([...updated, next], from === null ? next.id : nodes[0]?.id)
}
export function removeNode(nodes: RuleNode[], id: string, keep: 'yes' | 'no' = 'yes') {
  const source = nodes.find((n) => n.id === id)
  if (!source) return nodes
  const next = target(source, source.kind === 'condition' ? keep : 'next')
  const updated = nodes.filter((n) => n !== source).map((n) => redirect(n, id, next))
  return reorder(updated, nodes[0]?.id === id ? next : nodes[0]?.id)
}
export function swapWithNext(nodes: RuleNode[], id: string) {
  const a = nodes.find((n) => n.id === id)
  if (!a || a.kind === 'condition') return nodes
  const b = nodes.find((n) => n.id === a.next)
  if (!b || b.kind === 'condition') return nodes
  // Reordering a shared destination would silently change another branch.
  if (nodes.flatMap((n) => ports(n).map((p) => target(n, p))).filter((v) => v === b.id).length !== 1)
    return nodes
  const updated = nodes.map((n) =>
    n === a ? { ...a, next: b.next } : n === b ? { ...b, next: a.id } : redirect(n, a.id, b.id),
  )
  return reorder(updated, nodes[0]?.id === a.id ? b.id : nodes[0]?.id)
}
export function newNode(kind: RuleNode['kind'], nodes: RuleNode[]): RuleNode {
  let i = nodes.length + 1
  while (nodes.some((n) => n.id === 'step' + i)) i++
  const id = 'step' + i
  const base = { id, next: null }
  switch (kind) {
    case 'condition':
      return { id, kind, jql: 'assignee IS EMPTY', yes: null, no: null }
    case 'branch':
      return { ...base, kind, start: '', target: 'CHILDREN' }
    case 'assign':
      return { ...base, kind, user_id: null }
    case 'comment':
      return { ...base, kind, visibility: 'SHARED', body: '' }
    case 'notify':
      return { ...base, kind, body: '' }
    case 'create':
      return { ...base, kind, type_id: '', summary: '' }
    case 'edit':
      return { ...base, kind, field: 'flagged', value: true }
    case 'transition':
      return { ...base, kind, transition_code: '' }
    case 'http':
      return { ...base, kind, connection_id: '', body: '{{issue.key}}' }
  }
}
export function draftOf(rule: RuleDetail): RuleDraft {
  const { name, scope, actor_id, service_actor, trigger, nodes, allow_chaining } = rule
  return {
    name,
    scope,
    actor_id: service_actor ? null : actor_id,
    trigger,
    nodes,
    allow_chaining,
    ...(scope.kind === 'PROJECT' ? {} : { scope_confirmed: !!rule.scope_confirmed }),
  }
}
export const templates = ['blank', 'defect', 'deadline'] as const
export type Template = (typeof templates)[number]
export function starter(
  kind: Template,
  project_id: string,
  user_id: string,
  time_zone: string,
  locale: 'ru' | 'en',
): RuleDraft {
  const defaults = { scope: { kind: 'PROJECT' as const, project_id }, actor_id: null, allow_chaining: false }
  if (kind === 'defect')
    return {
      ...defaults,
      name: locale === 'ru' ? 'Назначение дефекта оплаты' : 'Assign payment defects',
      trigger: { event: 'issue.created' },
      nodes: [
        {
          id: 'a',
          kind: 'condition',
          jql: 'type = Bug AND component = Payment AND assignee IS EMPTY',
          yes: 'b',
          no: null,
        },
        { id: 'b', kind: 'assign', user_id, next: 'c' },
        {
          id: 'c',
          kind: 'comment',
          visibility: 'SHARED',
          body:
            locale === 'ru' ? 'Назначен ответственный по {{issue.key}}' : 'Owner assigned to {{issue.key}}',
          next: null,
        },
      ],
    }
  if (kind === 'deadline') {
    const body = locale === 'ru' ? 'Прошёл срок задачи {{issue.key}}' : '{{issue.key}} is overdue'
    return {
      ...defaults,
      name: locale === 'ru' ? 'Контроль просроченных задач' : 'Overdue reminders',
      trigger: {
        event: 'schedule',
        time: '09:00',
        time_zone,
        days: [1],
        jql: 'due < startOfDay() AND statusCategory != Done',
      },
      nodes: [
        { id: 'a', kind: 'condition', jql: 'assignee IS EMPTY', yes: 'b', no: 'c' },
        { id: 'b', kind: 'notify', user_id, body, next: null },
        { id: 'c', kind: 'notify', body, next: null },
      ],
    }
  }
  return { ...defaults, name: '', trigger: { event: 'manual' }, nodes: [] }
}

function complete(condition: RuleCondition): boolean {
  if ('items' in condition) return condition.items.length > 0 && condition.items.every(complete)
  if ('jql' in condition) return !!condition.jql.trim()
  if (condition.kind === 'field' && !['EMPTY', 'NOT_EMPTY'].includes(condition.operator))
    return condition.value !== undefined && condition.value !== ''
  return true
}
export function ready(node: RuleNode) {
  switch (node.kind) {
    case 'condition':
      return 'jql' in node ? !!node.jql.trim() : complete(node.condition)
    case 'branch':
      return !!node.start
    case 'create':
      return !!node.type_id && !!node.summary.trim()
    case 'edit':
      return (
        !!node.field &&
        (typeof node.value !== 'number' || Number.isFinite(node.value)) &&
        (!['summary', 'priority_id', 'flagged'].includes(node.field) ||
          (node.value !== null && node.value !== ''))
      )
    case 'assign':
      return true
    case 'transition':
      return 'transition_id' in node ? !!node.transition_id : !!node.transition_code.trim()
    case 'http':
      return !!node.connection_id && !!node.body.trim()
    case 'comment':
    case 'notify':
      return !!node.body.trim()
  }
}
export function conditionOf(kind: RuleCondition['kind']): RuleCondition {
  if (kind === 'jql') return { kind, jql: 'assignee IS EMPTY' }
  if (kind === 'field') return { kind, field: 'assignee_id', operator: 'EMPTY' }
  if (kind === 'related') return { kind, target: 'CHILDREN', jql: 'statusCategory != Done' }
  if (kind === 'role') return { kind, subject: 'ASSIGNEE', role: 'member' }
  return { kind, items: [conditionOf('field')] }
}
