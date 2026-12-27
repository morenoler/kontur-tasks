import type {
  WorkflowDraft,
  WorkflowGraph,
  WorkflowArc,
  SchemeView,
} from '../../../packages/contracts/src/workflows.js'
import type { Status } from '../../../packages/contracts/src/types.js'

export type Changes = Pick<WorkflowDraft, 'graph' | 'replacements'>
export type State = WorkflowGraph['states'][number]
type Replacement = Changes['replacements'][number]
export function changeStates(source: Changes, states: State[]): Changes {
  const ids = new Set(states.map((s) => s.status_id))
  return {
    graph: {
      ...source.graph,
      states,
      transitions: source.graph.transitions.filter(
        (tr) => ids.has(tr.from_status_id) && ids.has(tr.to_status_id),
      ),
    },
    replacements: source.replacements.filter((r) => !ids.has(r.from_status_id) && ids.has(r.to_status_id)),
  }
}
export function replacement(
  source: Changes,
  from: string,
  target?: Omit<Replacement, 'from_status_id'>,
): Changes {
  const replacements = source.replacements.filter((r) => r.from_status_id !== from)
  if (target) replacements.push({ from_status_id: from, ...target })
  return { ...source, replacements }
}

export function removedStates(view: SchemeView, source: Changes) {
  const retained = new Set(source.graph.states.map((s) => s.status_id))
  return view.graph.states.filter((s) => !retained.has(s.status_id))
}

export function transitionForm(arc: WorkflowArc, catalog: Status[]) {
  const done = (id: string) => catalog.find((s) => s.id === id)?.category === 'DONE'
  return {
    ...(arc.form.fields && { fields: arc.form.fields }),
    ...(!done(arc.from_status_id) && done(arc.to_status_id) && { resolution_id: { required: true } }),
  }
}

export function newArc(graph: WorkflowGraph): WorkflowArc {
  const from = graph.states.find((s) => s.initial) ?? graph.states[0]!
  const target = graph.states.find((s) => s.status_id !== from.status_id) ?? from
  const codes = new Set(graph.transitions.map((t) => t.code))
  let number = graph.transitions.length + 1
  while (codes.has('STEP_' + number)) number++
  return {
    code: 'STEP_' + number,
    name: '',
    name_en: '',
    from_status_id: from.status_id,
    to_status_id: target.status_id,
    form: {},
    conditions: { version: 1, all: [] },
    actions: { version: 1, items: [] },
  }
}

export function replaceAt<T>(items: T[], index: number, next?: T) {
  const copy = [...items]
  if (next === undefined) copy.splice(index, 1)
  else copy[index] = next
  return copy
}

export function changeArc(changes: Changes, index: number, next?: WorkflowArc): Changes {
  const graph = changes.graph
  return { ...changes, graph: { ...graph, transitions: replaceAt(graph.transitions, index, next) } }
}
