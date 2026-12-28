import type { Tx } from '../../db/src/index.js'
import type { FieldValue, DisplayField } from '../../contracts/src/fields.js'
import type { Validation, WorkflowGraph, WorkflowArc } from '../../contracts/src/workflows.js'
import { builtInFields } from '../../contracts/src/workflow-rules.js'
import type { Context } from './context.js'
import { normalizedValue } from './field-values.js'
import { fieldRules, type FieldRule } from './issue-fields.js'
import type { Scope } from './workflow-model.js'

export function systemField(field: string): field is (typeof builtInFields)[number] {
  return builtInFields.some((name) => name === field)
}

type Instructions = Pick<WorkflowArc, 'conditions' | 'actions' | 'form'>
// The process may narrow the project screen or make additional fields
// mandatory. It must never relax a project rule or elevate a field role.
export function planFields(fields: FieldRule[], arc: Instructions) {
  const errors: Validation['errors'] = []
  const index = new Map(fields.map((f) => [f.id, f]))
  const custom: DisplayField[] = []
  const values: Record<string, FieldValue> = {}
  const required = new Set<string>()
  for (const [i, check] of arc.conditions.all.entries()) {
    if (check.op === 'has_field' && !systemField(check.field) && !index.get(check.field)?.readable)
      errors.push({ field: 'conditions.all.' + i, code: 'UNAVAILABLE' })
  }
  for (const [i, step] of arc.actions.items.entries()) {
    if (step.op !== 'set') continue
    const field = 'actions.items.' + i
    const rule = index.get(step.field_id)
    if (!rule?.writable || !rule.readable) {
      errors.push({ field, code: 'UNAVAILABLE' })
      continue
    }
    const value = normalizedValue(rule.kind, step.value, rule.options)
    if (value === undefined || (value === null && rule.required)) errors.push({ field, code: 'INVALID' })
    else values[rule.id] = value
  }
  const screen = arc.form.fields ?? fields.filter((f) => f.readable && !Object.hasOwn(values, f.id))
  for (const [i, entry] of screen.entries()) {
    const rule = index.get(entry.id)
    const field = 'form.fields.' + i
    if (!rule?.readable || (entry.required && !rule.writable)) {
      errors.push({ field, code: 'UNAVAILABLE' })
      continue
    }
    if (Object.hasOwn(values, rule.id)) {
      errors.push({ field, code: 'DUPLICATE' })
      continue
    }
    const { id, name, kind, position, value, options, writable } = rule
    if (entry.required) required.add(id)
    custom.push({
      id,
      name,
      kind,
      position,
      value,
      options,
      writable,
      required: entry.required || rule.required,
    })
  }
  const supplied = new Set([...custom.filter((f) => f.writable).map((f) => f.id), ...Object.keys(values)])
  if (fields.some((f) => f.required && !supplied.has(f.id)))
    errors.push({ field: 'form', code: 'MISSING_SOURCE' })
  const rules = fields.map((f) => (required.has(f.id) ? { ...f, required: true } : f))
  return { errors, custom, values, rules }
}

export async function validateScreens(
  tx: Tx,
  ctx: Context,
  scope: Scope,
  graph: WorkflowGraph,
  errors: Validation['errors'],
) {
  const explicit = graph.transitions.flatMap((arc, i) =>
    arc.form.fields ||
    arc.actions.items.some((a) => a.op === 'set') ||
    arc.conditions.all.some((c) => c.op === 'has_field' && !systemField(c.field))
      ? [{ arc, i }]
      : [],
  )
  if (!explicit.length) return
  const seen = new Set<string>()
  const error = (field: string, code: string) => {
    if (!seen.has(field + ':' + code)) errors.push({ field, code })
    seen.add(field + ':' + code)
  }
  for (const project of scope.projects) {
    const referenced = new Map<string, Set<string>>()
    for (const type of project.types) {
      const fields = await fieldRules(tx, ctx, { project_id: project.id, type_id: type.id }, 'TRANSITION')
      for (const { arc, i } of explicit) {
        const prefix = 'transitions.' + i + '.'
        const plan = planFields(fields, arc)
        for (const e of plan.errors) error(prefix + e.field, e.code)
        for (const [j, a] of arc.actions.items.entries()) {
          if (a.op !== 'set' || fields.find((f) => f.id === a.field_id)?.kind !== 'USER') continue
          const value = plan.values[a.field_id]
          if (typeof value !== 'string') continue
          const paths = referenced.get(value) ?? new Set<string>()
          paths.add(prefix + 'actions.items.' + j)
          referenced.set(value, paths)
        }
      }
    }
    // Collect ids only after successful type normalization and check them
    // together so a shared graph cannot point to an outsider in one project.
    if (referenced.size) {
      const active = await tx
        .selectFrom('project_access')
        .select('user_id')
        .where('project_id', '=', project.id)
        .where('user_id', 'in', [...referenced.keys()])
        .execute()
      for (const { user_id } of active) referenced.delete(user_id)
      for (const paths of referenced.values()) for (const path of paths) error(path, 'UNAVAILABLE')
    }
  }
}

/** One arc is applied to every binding in this scheme. Offer only inputs
 * available on every transition screen. Retain the strictest requirements. */
export async function commonWorkflowFields(tx: Tx, ctx: Context, scope: Scope) {
  let common: DisplayField[] | undefined
  for (const p of scope.projects) {
    for (const type of p.types) {
      const rules = await fieldRules(tx, ctx, { project_id: p.id, type_id: type.id }, 'TRANSITION')
      const eligible = rules.filter((f) => f.readable)
      if (!common)
        common = eligible.map(({ id, name, kind, position, value, options, writable, required }) => ({
          id,
          name,
          kind,
          position,
          value,
          options,
          writable,
          required,
        }))
      else {
        const indexed = new Map(eligible.map((r) => [r.id, r]))
        common = common.flatMap((field) => {
          const match = indexed.get(field.id)
          return match
            ? [
                {
                  ...field,
                  required: field.required || match.required,
                  writable: field.writable && match.writable,
                },
              ]
            : []
        })
      }
      if (!common.length) return []
    }
  }
  return common ?? []
}
