import { questionVisible, type FormSchema } from '../../../packages/contracts/src/forms.js'
import type { DisplayField } from '../../../packages/contracts/src/fields.js'
import { fieldPatch, type Values } from './field-model.js'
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
