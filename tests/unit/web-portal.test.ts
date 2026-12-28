import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { FormSchema } from '../../packages/contracts/src/forms.js'
import { visibleQuestions, answerFields, recoverAnswers } from '../../apps/web/src/form-values.js'
import { portalColor, requestSearch, serviceSlug } from '../../apps/web/src/portal-model.js'
const form: FormSchema = {
  title: 'Доступ',
  revision_id: 'version',
  questions: [
    { key: 'subject', label: 'Тема', required: true, kind: 'TEXT', options: [] },
    {
      key: 'equipment',
      label: 'Модель',
      required: true,
      kind: 'TEXT',
      options: [],
      when: { key: 'subject', equals: 'Оборудование' },
    },
    {
      key: 'serial',
      label: 'Номер',
      required: true,
      kind: 'TEXT',
      options: [],
      when: { key: 'equipment', equals: 'Ноутбук' },
    },
  ],
}
test('S1-01 переход между ветками портальной формы убирает скрытые ответы из публикации и предпросмотра', () => {
  const hidden = visibleQuestions(form, { subject: 'Заявка', equipment: 'Ноутбук', serial: '491' }, 'UTC')
  assert.deepEqual(hidden.answers, { subject: 'Заявка' })
  const visible = visibleQuestions(form, { subject: 'Оборудование', equipment: 'Ноутбук' }, 'UTC')
  assert.deepEqual(visible.errors, { serial: 'required' })
  assert.deepEqual(
    answerFields(form, { subject: 'Заявка', equipment: 'Ноутбук', serial: '491' }).map((item) => item.id),
    ['subject'],
  )
})
test('S1-03 адрес портала и фирменный цвет безопасно ограничены, поиск использует URLSearchParams', () => {
  assert.equal(serviceSlug('first-service'), true)
  for (const input of ['../forms', 'external/a', 'a?b#', 'a', 'A', '/_', '%2e%2e'])
    assert.equal(serviceSlug(input), false)
  assert.equal(portalColor('#00aBcD'), '#00aBcD')
  assert.equal(portalColor('url(/private)'), '#2454c5')
  assert.equal(requestSearch('A&B ?#', 'open'), 'q=A%26B+%3F%23&closed=false')
  assert.equal(requestSearch(' ', 'all'), '')
  assert.equal(requestSearch('', 'closed'), 'closed=true')
})

test('S1-01 S1-10: после публикации сохраняем совместимые правки, не подставляем старые ответы в переименованные или скрытые поля', () => {
  const values = {
    subject: 'Согласовать закупку',
    equipment: 'Ноутбук',
    serial: '31',
    secret: 'Не показывать',
  }
  const updated: FormSchema = {
    ...form,
    revision_id: 'v2',
    questions: [
      form.questions[0]!,
      { ...form.questions[1]!, label: 'Код оборудования' },
      { ...form.questions[2]!, when: { key: 'subject', equals: 'Другое' } },
    ],
  }
  assert.deepEqual(recoverAnswers(updated, { form, values }), { subject: values.subject })
  assert.deepEqual(visibleQuestions(form, recoverAnswers(form, { form, values }), 'UTC').answers, {
    subject: values.subject,
  })
  const choice = {
    key: 'item',
    label: 'Размер',
    required: false,
    kind: 'SINGLE_SELECT' as const,
    options: [{ id: 'x', name: 'Большой' }],
  }
  const old = { ...form, questions: [choice] }
  const replacement = { ...form, questions: [{ ...choice, options: [{ id: 'x', name: 'Средний' }] }] }
  const saved = { form: old, values: { item: 'x' } }
  assert.deepEqual(recoverAnswers(old, saved), saved.values)
  assert.deepEqual(recoverAnswers(replacement, saved), {})
})
