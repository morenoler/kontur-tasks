import { questionVisible, type FormSchema } from '../../../packages/contracts/src/forms.js'
import type { DisplayField } from '../../../packages/contracts/src/fields.js'
import { fieldPatch, type Values } from './field-model.js'

export type SavedAnswers = { form: FormSchema; values: Values }
// A publication may reuse a key for a new meaning. Only offer edits for
// unchanged questions. The ordinary visibility and validation pass still runs.
export function recoverAnswers(form: FormSchema, saved?: SavedAnswers): Values {
  if (!saved) return {}
  const result: Values = {}
  for (const field of form.questions) {
    if (!Object.hasOwn(saved.values, field.key)) continue
    const old = saved.form.questions.find((item) => item.key === field.key)
    if (
      old?.kind !== field.kind ||
      old.label !== field.label ||
      old.when?.key !== field.when?.key ||
      JSON.stringify(old.when?.equals) !== JSON.stringify(field.when?.equals)
    )
      continue
    const value = saved.values[field.key]!
    if (old.options.length || field.options.length) {
      const fits = (id: unknown) =>
        field.options.some(
          (option) =>
            option.id === id &&
            old.options.some((previous) => previous.id === id && previous.name === option.name),
        )
      if (Array.isArray(value) ? !value.every(fits) : value !== null && !fits(value)) continue
    }
    result[field.key] = value
  }
  return result
}

export function visibleQuestions(schema: FormSchema, draft: Values, zone: string) {
  const fields: DisplayField[] = []
  const answers: Values = {}
  const errors: ReturnType<typeof fieldPatch>['errors'] = {}
  for (const q of schema.questions) {
    if (!questionVisible(q, answers)) continue
    const field: DisplayField = {
      id: q.key,
      name: q.label,
      kind: q.kind,
      value: null,
      position: fields.length,
      required: q.required,
      writable: true,
      options: q.options.map((o) => ({ ...o, active: true })),
    }
    fields.push(field)
    const next = fieldPatch([field], draft, zone)
    Object.assign(errors, next.errors)
    const value = next.body.custom_fields?.[q.key]
    if (value != null)
      answers[q.key] = Array.isArray(value)
        ? q.options.filter((o) => value.includes(o.id)).map((o) => o.id)
        : value
  }
  return { fields, answers, errors }
}

export function answerFields(form: FormSchema, answers: Values) {
  const visible: Values = {}
  const fields: DisplayField[] = []
  for (const question of form.questions) {
    if (!questionVisible(question, visible)) continue
    const value = answers[question.key] ?? null
    visible[question.key] = value
    fields.push({
      id: question.key,
      name: question.label,
      kind: question.kind,
      value,
      position: fields.length,
      required: question.required,
      writable: false,
      options: question.options.map((o) => ({ ...o, active: true })),
    })
  }
  return fields
}
