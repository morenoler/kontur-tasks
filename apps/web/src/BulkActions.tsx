import { useQuery } from '@tanstack/react-query'
import { ListChecks, SearchCheck } from 'lucide-react'
import { useState } from 'react'
import type { BatchPage, BatchInput, BatchOptions } from '../../../packages/contracts/src/batches.js'
import type { ProjectDetail } from '../../../packages/contracts/src/types.js'
import type { Component } from '../../../packages/contracts/src/components.js'
import type { SearchRow } from './read-models'
import { FieldInputs, useCustomDraft } from './CustomFields'
import { failure } from './identity'
import { MoveFields, moveParameters } from './MoveFields'
import { BatchReview } from './BatchReview'
import { Loading } from './frame'
import { useText } from './locale'
import { issueText } from './issue-text'
import { useProject, useCatalogLabel } from './project-context'
import { Cancel, Dialog, More, Problem, Submit, requireConfirmation } from './ui'
import { useCommand, usePages, useSite } from './work-context'

const words = {
  title: ['Массовая операция', 'Bulk change'],
  picked: ['Выбрано', 'Selected'],
  all: ['Все из поиска', 'All search results'],
  open: ['Изменить выбранные', 'Change selected'],
  clear: ['Снять выбор', 'Clear selection'],
  scope: ['В выборке', 'Issues in selection'],
  help: [
    'Проверьте изменения перед запуском. План действителен 15 минут.',
    'Review changes before running. Plans are valid for 15 minutes.',
  ],
  operation: ['Действие', 'Action'],
  preview: ['Проверить изменения', 'Review changes'],
  EDIT: ['Правка полей', 'Edit fields'],
  MOVE: ['Перенести в проект', 'Move to project'],
  clone: [
    'Задачу из выпущенной версии перенести нельзя. Создайте копию.',
    'An issue fixed in a published version cannot be moved. Clone it instead.',
  ],
  TRANSITION: ['Переход', 'Transition'],
  ARCHIVE: ['Архивировать', 'Archive'],
  DELETE: ['В корзину', 'Move to trash'],
  SECURITY: ['Изменить видимость', 'Change visibility'],
  archive: [
    'Вместе с задачами в архив попадут их активные подзадачи.',
    'Active subtasks will be archived with their parent.',
  ],
  trash: [
    'Задачи и подзадачи будут скрыты. Восстановление доступно 30 суток.',
    'Issues and subtasks will be hidden. You can restore them for 30 days.',
  ],
  access: [
    'Изменение видимости затронет и подзадачи. Проверьте состав читателей.',
    'Visibility changes apply to subtasks as well. Review who will have access.',
  ],
  unrestricted: ['Все участники проекта', 'All project members'],
  mode: ['Действие со списком', 'List action'],
  ADD: ['Добавить', 'Add'],
  REMOVE: ['Убрать', 'Remove'],
  REPLACE: ['Заменить', 'Replace'],
  choose: ['Выберите значение', 'Choose a value'],
  addFlag: ['Установить флаг', 'Set flag'],
  removeFlag: ['Снять флаг', 'Clear flag'],
  field: ['Поле', 'Field'],
  labelHint: ['Через запятую, без пробелов в метке', 'Separate with commas, no spaces in a label'],
  validate: [
    'Предложены переходы для первой задачи группы. Каждая строка будет проверена отдельно.',
    'Transitions are from the first issue in each group. Each row will be checked.',
  ],
  revision: ['Процесс', 'Workflow'],
  none: ['Нет доступных переходов', 'No available transitions'],
  single: [
    'Для этого действия выберите задачи одного проекта.',
    'Select issues from one project for this action.',
  ],
  dateHint: ['Оставьте поле пустым, чтобы очистить дату.', 'Leave the field blank to clear the date.'],
} as const
type Picked = Map<string, number>
type Selection = BatchInput['selection']
type Group = BatchOptions['groups'][number]
type EditField =
  | 'flagged'
  | 'labels'
  | 'components'
  | 'assignee_id'
  | 'priority_id'
  | 'due_date'
  | 'start_date'
  | 'points'
  | 'summary'
  | 'description'
  | 'reporter_id'

function Arc({ group, index, project }: { group: Group; index: number; project?: ProjectDetail }) {
  const [arc, setArc] = useState('')
  const t = useText(words),
    label = useCatalogLabel(),
    task = useText(issueText)
  const current = group.transitions.find((row) => row.id === arc)
  const resolution = current?.fields.resolution_id
  const custom = useCustomDraft(current?.fields.custom_fields ?? [])
  const prefix = 'arc-' + index
  return (
    <fieldset className="batch-arc">
      <legend>
        {t('revision')} {group.workflow_version_id.slice(0, 8)} · {group.source} · {group.example} (
        {group.count})
      </legend>
      <label className="field">
        {t('TRANSITION')}
        <select
          required
          className="control"
          name={prefix}
          value={arc}
          onChange={(e) => setArc(e.target.value)}
        >
          <option value="">{t(group.transitions.length ? 'choose' : 'none')}</option>
          {group.transitions.map((r) => (
            <option key={r.id} value={r.id}>
              {label(r)} → {label(r.to_status)}
            </option>
          ))}
        </select>
      </label>
      {resolution?.required && (
        <label className="field">
          {task('resolution_id')}
          <select required name={prefix + '-resolution'} className="control">
            <option value="">{t('choose')}</option>
            {resolution.options.map((r) => (
              <option key={r.id} value={r.id}>
                {label(r)}
              </option>
            ))}
          </select>
        </label>
      )}
      {!!current?.fields.custom_fields?.length && (
        <>
          <FieldInputs model={custom} project={project} checked={false} />
          <input type="hidden" name={prefix + '-fields'} value={JSON.stringify(custom.body ?? {})} />
        </>
      )}
    </fieldset>
  )
}
function ScopeFields({
  operation,
  project,
  options,
}: {
  operation: BatchInput['operation']
  project?: ProjectDetail
  options: BatchOptions
}) {
  const t = useText(words),
    task = useText(issueText),
    label = useCatalogLabel()
  const [field, select] = useState<EditField>('flagged')
  const [mode, change] = useState('ADD')
  const path = '/projects/' + project?.id
  const components = usePages<Component>(path + '/components?limit=100', !!project && field === 'components')
  const levels = usePages<{ id: string; name: string }>(
    path + '/available-levels?limit=100',
    !!project && operation === 'SECURITY',
  )
  if (operation === 'MOVE')
    return project && options.move ? <MoveFields source={project} options={options.move} /> : <Loading />
  if (operation === 'DELETE' || operation === 'ARCHIVE')
    return <div className="note warning">{t(operation === 'DELETE' ? 'trash' : 'archive')}</div>
  if (operation === 'TRANSITION')
    return (
      <>
        <p className="small muted">{t('validate')}</p>
        {options.groups.map((group, index) => (
          <Arc
            key={group.workflow_version_id + group.from_status_id}
            group={group}
            project={project}
            index={index}
          />
        ))}
      </>
    )
  if (operation === 'SECURITY')
    return project ? (
      <>
        <p className="note warning">{t('access')}</p>
        <label className="field">
          {task('security_level_id')}
          <select required className="control" name="level">
            <option value="">{t('choose')}</option>
            <option value="-">{t('unrestricted')}</option>
            {levels.items.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
        </label>
        <More list={levels} />
        {levels.isError && <Problem reason={levels.error} />}
      </>
    ) : (
      <p>{t('single')}</p>
    )
  const fields: EditField[] = [
    'flagged',
    'labels',
    'due_date',
    'start_date',
    'points',
    'summary',
    'description',
  ]
  if (project) fields.push('priority_id', 'assignee_id', 'reporter_id', 'components')
  return (
    <>
      <label className="field">
        {t('field')}
        <select
          className="control"
          name="field"
          value={field}
          onChange={(e) => select(e.target.value as EditField)}
        >
          {fields.map((key) => (
            <option value={key} key={key}>
              {task(key)}
            </option>
          ))}
        </select>
      </label>
      {(field === 'labels' || field === 'components') && (
        <label className="field">
          {t('mode')}
          <select className="control" name="mode" value={mode} onChange={(e) => change(e.target.value)}>
            {(['ADD', 'REMOVE', 'REPLACE'] as const).map((m) => (
              <option key={m} value={m}>
                {t(m)}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="field" key={field}>
        {task(field)}
        {field === 'flagged' ? (
          <select name="value" className="control">
            <option value="1">{t('addFlag')}</option>
            <option value="0">{t('removeFlag')}</option>
          </select>
        ) : field === 'labels' ? (
          <input
            name="value"
            className="control"
            placeholder={t('labelHint')}
            required={mode !== 'REPLACE'}
          />
        ) : field === 'components' ? (
          <select multiple name="value" className="control" required={mode !== 'REPLACE'}>
            {components.items
              .filter((c) => c.active || mode === 'REMOVE')
              .map((c) => (
                <option value={c.id} key={c.id}>
                  {c.name}
                </option>
              ))}
          </select>
        ) : field === 'assignee_id' || field === 'reporter_id' ? (
          <select name="value" className="control" required>
            <option value="">{t('choose')}</option>
            {field === 'assignee_id' && <option value="-">{task('unassigned')}</option>}
            {project?.members
              .filter((p) => field === 'reporter_id' || p.assignable)
              .map((m) => (
                <option value={m.id} key={m.id}>
                  {m.name}
                </option>
              ))}
          </select>
        ) : field === 'priority_id' ? (
          <select name="value" required className="control">
            <option value="">{t('choose')}</option>
            {project?.priorities.map((p) => (
              <option key={p.id} value={p.id}>
                {label(p)}
              </option>
            ))}
          </select>
        ) : field === 'points' ? (
          <input className="control" name="value" type="number" step="0.01" min="0" />
        ) : field === 'summary' ? (
          <input name="value" className="control" required maxLength={255} />
        ) : field === 'description' ? (
          <textarea name="value" rows={4} className="control" />
        ) : (
          <>
            <input className="control" name="value" type="date" />
            <span className="field-hint">{t('dateHint')}</span>
          </>
        )}
      </label>
      {field === 'components' && (
        <>
          <More list={components} />
          {components.isError && <Problem reason={components.error} />}
        </>
      )}
    </>
  )
}

function parameters(form: FormData, operation: BatchInput['operation'], options: BatchOptions) {
  const text = (key: string) => String(form.get(key) ?? '')
  if (operation === 'MOVE') return moveParameters(form)
  if (operation === 'SECURITY') return { security_level_id: text('level') === '-' ? null : text('level') }
  if (operation === 'TRANSITION')
    return {
      transitions: options.groups.map((group, index) => {
        const name = 'arc-' + index
        return {
          workflow_version_id: group.workflow_version_id,
          from_status_id: group.from_status_id,
          transition_id: text(name),
          fields: {
            ...(text(name + '-resolution') && { resolution_id: text(name + '-resolution') }),
            ...(text(name + '-fields') && { custom_fields: JSON.parse(text(name + '-fields')) }),
          },
        }
      }),
    }
  if (operation !== 'EDIT') return {}
  const field = text('field'),
    value = text('value'),
    mode = text('mode')
  if (field === 'labels')
    return {
      labels: {
        mode,
        values: value
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      },
    }
  if (field === 'components') return { component_ids: { mode, values: form.getAll('value') } }
  if (field === 'points') return { points: value ? Number(value) : null }
  if (field === 'flagged') return { flagged: value === '1' }
  if (field === 'description' || field === 'summary') return { [field]: value }
  return { [field]: value && value !== '-' ? value : null }
}

export function BatchForm({ selection, close }: { selection: Selection; close: () => void }) {
  const t = useText(words),
    label = useCatalogLabel()
  const { api, key } = useSite()
  const options = useQuery({
    queryKey: [...key, '/batches/options', selection],
    gcTime: 0,
    staleTime: Infinity,
    queryFn: ({ signal }) =>
      api.request<BatchOptions>('/batches/options', { method: 'POST', signal, body: selection }),
  })
  const scope = options.data
  const project = useProject(scope?.projects.length === 1 ? scope.projects[0] : undefined).data
  const [action, choose] = useState<BatchInput['operation']>('EDIT')
  const [review, show] = useState<BatchPage | null>(null)
  const check = useCommand<BatchPage>(show)
  const [moveLabels, setLabels] = useState<Record<string, string>>({})
  const names: Record<string, string> = action === 'MOVE' ? { ...moveLabels } : {}
  if (review) {
    if (project) {
      for (const member of project.members) names[member.id] = member.name
      for (const entry of [...project.priorities, ...project.statuses, ...project.resolutions])
        names[entry.id] = label(entry)
    }
  }
  const actions: BatchInput['operation'][] = ['EDIT', 'TRANSITION', 'ARCHIVE', 'DELETE']
  if (scope?.move && project) actions.splice(1, 0, 'MOVE')
  if (project?.permissions.includes('issue.set_security')) actions.push('SECURITY')
  return (
    <>
      <Dialog
        title={t('title')}
        onClose={close}
        busy={check.isPending}
        className={review ? 'batch-obscured' : ''}
      >
        {options.isError ? (
          <Problem reason={options.error} />
        ) : !scope ? (
          <Loading />
        ) : (
          <form
            className="dialog-form"
            onKeyDown={requireConfirmation}
            onSubmit={(event) => {
              event.preventDefault()
              const form = new FormData(event.currentTarget)
              if (action === 'MOVE') {
                if (!form.has('names')) return
                setLabels(JSON.parse(String(form.get('names'))))
              }
              if (!check.isPending)
                check.mutate({
                  path: '/batches/preview',
                  options: {
                    method: 'POST',
                    body: {
                      operation: action,
                      selection,
                      parameters: parameters(form, action, scope),
                    },
                  },
                })
            }}
          >
            <strong>
              {t('scope')} · {scope.total}
            </strong>
            <label className="field">
              {t('operation')}
              <select
                className="control"
                value={action}
                onChange={(e) => {
                  check.reset()
                  choose(e.target.value as BatchInput['operation'])
                }}
              >
                {actions.map((op) => (
                  <option key={op} value={op}>
                    {t(op)}
                  </option>
                ))}
              </select>
            </label>
            <ScopeFields key={action} operation={action} project={project} options={scope} />
            <span className="small muted">{t('help')}</span>
            {check.isError &&
              (failure(check.error).errors?.some((r) => r.code === 'CLONE_RELEASED_FIX') ? (
                <p role="alert" className="field-error">
                  {t('clone')}
                </p>
              ) : (
                <Problem reason={check.error} />
              ))}
            <div className="dialog-actions">
              <Cancel onClick={close} disabled={check.isPending} />
              <Submit busy={check.isPending} icon={SearchCheck}>
                {t('preview')}
              </Submit>
            </div>
          </form>
        )}
      </Dialog>
      {review && <BatchReview plan={review} names={names} close={close} back={() => show(null)} />}
    </>
  )
}

export function BulkToolbar({ picked, query, clear }: { picked: Picked; query: string; clear: () => void }) {
  const t = useText(words)
  const [selection, open] = useState<Selection>()
  return (
    <div className="batch-toolbar">
      <button
        type="button"
        className="button compact"
        onClick={() =>
          open(
            picked.size ? { issues: [...picked].map(([id, version]) => ({ id, version })) } : { jql: query },
          )
        }
      >
        <ListChecks size={16} aria-hidden />
        {t(picked.size ? 'open' : 'title')}
      </button>
      {picked.size ? (
        <>
          <span className="small">
            {t('picked')} · {picked.size}
          </span>
          <button type="button" className="text-action" onClick={clear}>
            {t('clear')}
          </button>
        </>
      ) : (
        <span className="small muted">{t('all')}</span>
      )}
      {selection && <BatchForm selection={selection} close={() => open(undefined)} />}
    </div>
  )
}
export function togglePicked(picked: Picked, row: SearchRow) {
  const next = new Map(picked)
  if (!next.delete(row.id)) next.set(row.id, row.version)
  return next
}
