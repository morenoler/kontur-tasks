import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { FormSchema } from '../../packages/contracts/src/forms.js'
import { visibleQuestions, answerFields } from '../../apps/web/src/form-values.js'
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
