import type { FieldValue } from '../../contracts/src/fields.js'
import {
  questionVisible,
  type FormDraft,
  type FormInput,
  type FormSchema,
} from '../../contracts/src/forms.js'
import { newIssue } from '../../contracts/src/issues.js'
import type { FrozenForm } from '../../db/src/form-schema.js'
import type { Tx } from '../../db/src/index.js'
import type { Context } from './context.js'
import { invalid, Problem } from './errors.js'
import { normalizedValue } from './field-values.js'
import { fieldRules } from './issue-fields.js'
import { resolveType } from './issues.js'

type Field = FormSchema['questions'][number]
function parseValue(field: Field, value: FieldValue) {
  return normalizedValue(
    field.kind,
    value,
    field.options.map((o) => ({ ...o, active: true })),
  )
}
const builtin = new Map<string, Field['kind']>([
  ['summary', 'TEXT'],
  ['description', 'LONG_TEXT'],
  ['start_date', 'DATE'],
  ['due_date', 'DATE'],
])

export async function freezeForm(
  tx: Tx,
  actor: Context,
  project_id: string,
  draft: FormDraft,
  source_version: number,
): Promise<FrozenForm> {
  const { type_id, title, mode, questions } = draft
  const type = await resolveType(tx, project_id, type_id)
  if (type.level === -1) invalid('type_id', 'PARENT_REQUIRED')
  const scope = { project_id, type_id }
  const rules = await fieldRules(tx, actor, scope, 'CREATE')
  const audience = mode === 'CREATORS' ? rules : await fieldRules(tx, actor, scope, 'CREATE', true, 'form')
  const required = new Set([
    'summary',
    ...rules.filter((f) => f.required && f.value === null).map((f) => f.id),
  ])
  const used = new Set<string>(),
    fields: Field[] = []
  for (const [i, question] of questions.entries()) {
    const { target, ...q } = question
    const field = 'questions.' + i
    if (used.has(target) || fields.some((f) => f.key === q.key)) invalid(field, 'DUPLICATE')
    used.add(target)
    if (q.required && !q.when) required.delete(target)
    if (q.when) {
      const previous = fields.find((f) => f.key === q.when!.key)
      const expected = previous && parseValue(previous, q.when.equals)
      if (expected == null || JSON.stringify(expected) !== JSON.stringify(q.when.equals))
        invalid(field + '.when', 'INVALID_CONDITION')
    }
    const core = builtin.get(target)
    if (core) {
      fields.push({ ...q, kind: core, options: [] })
      continue
    }
    const rule = rules.find((f) => f.id === target && f.readable && f.writable)
    if (!rule || rule.kind === 'USER' || !audience.some((f) => f.id === target && f.readable && f.writable))
      invalid(field + '.target', 'UNAVAILABLE')
    const options = rule.options.filter((o) => o.active).map(({ id, name }) => ({ id, name }))
    if (!options.length && rule.kind.endsWith('_SELECT')) invalid(field + '.target', 'NO_OPTIONS')
    fields.push({ ...q, kind: rule.kind, options })
  }
  if (required.size) invalid('questions', 'REQUIRED_SOURCE')
  return { mode, type_id, title, questions, fields, source_version }
}

// Revalidate against the frozen, ordered questions. Never copy answer names
// onto an issue or inspect hidden answers when evaluating a condition.
export function mapAnswers(schema: FrozenForm, body: FormInput) {
  if (Object.keys(body.answers).some((k) => !schema.fields.some((q) => q.key === k)))
    invalid('answers', 'UNKNOWN_FIELD')
  const seen: FormInput['answers'] = {}
  const custom_fields: Record<string, FieldValue> = {}
  const values: Record<string, FieldValue> = {}
  for (const [i, q] of schema.fields.entries()) {
    const field = 'answers.' + q.key
    const supplied = Object.hasOwn(body.answers, q.key)
    if (!questionVisible(q, seen)) {
      if (supplied) invalid(field, 'HIDDEN')
      continue
    }
    const value = supplied ? parseValue(q, body.answers[q.key]!) : null
    if (value === undefined) invalid(field)
    if (value === null) {
      if (q.required) invalid(field, 'REQUIRED')
      continue
    }
    seen[q.key] = value
    const target = schema.questions[i]!.target
    if (builtin.has(target)) values[target] = value
    else custom_fields[target] = value
  }
  const parsed = newIssue.safeParse({ ...values, custom_fields, type_id: schema.type_id })
  if (!parsed.success) invalid('answers')
  const { start_date, due_date } = parsed.data
  if (start_date && due_date && start_date > due_date)
    invalid('answers.' + schema.questions.find((q) => q.target === 'due_date')!.key, 'BEFORE_START')
  return parsed.data
}

/** A changed kind or a newly private field must never silently change the
 * meaning of an old answer or expose a restricted option through a live link. */
export async function ensureCompatible(
  tx: Tx,
  actor: Context,
  project_id: string,
  schema: FrozenForm,
  service: boolean,
) {
  const scope = { project_id, type_id: schema.type_id }
  const rules = await fieldRules(tx, actor, scope, 'CREATE', true, service ? 'form' : 'actor')
  const available = new Set<string>()
  for (const [i, { target }] of schema.questions.entries()) {
    if (builtin.has(target)) continue
    const f = rules.find((r) => r.id === target && r.readable && r.writable)
    const field = schema.fields[i]!
    if (
      !f ||
      f.kind !== field.kind ||
      field.options.some((o) => !f.options.some((c) => c.id === o.id && c.active && c.name === o.name))
    )
      throw new Problem('CONFLICT')
    if (field.required && !field.when) available.add(target)
  }
  if (rules.some((r) => r.required && r.value === null && !available.has(r.id))) throw new Problem('CONFLICT')
}
