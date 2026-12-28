import { useState } from 'react'
import { ArrowRight, ClipboardCheck, RefreshCw } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import type { BatchPage, BatchItem } from '../../../packages/contracts/src/batches.js'
import type { Accepted } from '../../../packages/contracts/src/jobs.js'
import { SourceReport } from './SourceReport'
import { Loading } from './frame'
import { useLocale, useText } from './locale'
import { issueText } from './issue-text'
import { formatDate } from './projects'
import { Dialog, More, Problem, Submit, requireConfirmation } from './ui'
import { usePages, useSite, useCommand, useInvalidate } from './work-context'
import './styles/batches.css'

const words = {
  preview: ['Предпросмотр', 'Preview'],
  confirm: ['Подтвердить изменения', 'Confirm changes'],
  report: ['Результаты по строкам', 'Row results'],
  back: ['Назад', 'Back'],
  expires: ['План действует до', 'Plan expires'],
  total: ['Всего', 'Total'],
  pending: ['Ожидают', 'Pending'],
  success: ['Выполнено', 'Completed'],
  failed: ['Ошибки', 'Failed'],
  skipped: ['Пропущено', 'Skipped'],
  refresh: ['Обновить', 'Refresh'],
  noChange: ['Без изменений', 'No changes'],
  old: ['Было', 'Before'],
  next: ['Станет', 'After'],
  parent_row: ['Запись родителя', 'Parent record'],
  duplicateKey: ['Уже есть задача с таким ключом', 'An issue with this key already exists'],
  unknownKey: ['Подтвердите создание с новым системным номером', 'Confirm creation with a new number'],
  unavailableKey: ['Ключ недоступен', 'This key is unavailable'],
  missingSummary: ['Укажите название задачи', 'Enter an issue summary'],
  missingType: ['Проверьте тип задачи', 'Check the issue type'],
  transition: ['Измените статус через переход', 'Use a transition to change status'],
  conversion: ['Для изменения типа используйте преобразование', 'Use conversion to change type'],
  project_id: ['Проект', 'Project'],
  fix_ids: ['Исправленные версии', 'Fix versions'],
  affects_ids: ['Затронутые версии', 'Affected versions'],
  component_ids: ['Компоненты', 'Components'],
  type_id: ['Тип', 'Type'],
  external_id: ['Внешний идентификатор', 'External ID'],
  work_action: ['Действие', 'Action'],
  transition_path: ['Путь по статусам', 'Status path'],
  work_assignee: ['Исполнитель', 'Assignee'],
  resolution_id: ['Резолюция', 'Resolution'],
  team_id: ['Команда', 'Team'],
  CREATE: ['Создать работу', 'Create work item'],
  UPDATE: ['Сверить и обновить', 'Review and update'],
  KEEP: ['Сохранить локальную версию', 'Keep local version'],
  mappingChanged: ['Привязка изменилась. Проверьте файл повторно', 'Mapping changed. Check the file again'],
  boardMissing: ['Работа не попадает на доску команды', 'Work item is outside the team board'],
  needResolution: ['Выберите резолюцию для перехода', 'Select a resolution for this transition'],
  parent_id: ['Родитель', 'Parent'],
  status_id: ['Статус', 'Status'],
  secure: ['Сопоставьте ограничения видимости', 'Map visibility levels'],
  wider: [
    'После переноса появятся новые читатели. Выберите более узкий уровень доступа.',
    'Choose a narrower level to avoid adding readers.',
  ],
  reparent: ['Сначала привяжите задачи к другому эпику', 'Reparent the issues before moving this epic'],
  mapping: ['Нужно выбрать соответствие', 'Select a mapping'],
  clone: ['Создайте копию задачи выпущенной версии', 'Clone the issue fixed in a published version'],
  lost: ['Будут потеряны поля', 'Fields to remove'],
  access: ['Изменение доступа', 'Access change'],
  HIDDEN: ['Задача будет скрыта', 'Issue will be hidden'],
  CHANGED: ['Изменится круг читателей', 'Readers will change'],
  RESTRICTED: ['Видимость ограничена', 'Visibility is restricted'],
  state: ['Состояние', 'State'],
  yes: ['Да', 'Yes'],
  no: ['Нет', 'No'],
  READY: ['Готово', 'Ready'],
  ACTIVE: ['Активна', 'Active'],
  ARCHIVED: ['В архиве', 'Archived'],
  TRASH: ['В корзине', 'In trash'],
  EDIT: ['Правка полей', 'Edit fields'],
  SECURITY: ['Видимость', 'Visibility'],
  ARCHIVE: ['Архивирование', 'Archive'],
  DELETE: ['В корзину', 'Trash'],
  TRANSITION: ['Переход', 'Transition'],
  MOVE: ['Перенос', 'Move'],
  IMPORT: ['Импорт', 'Import'],
  PENDING: ['Ожидает', 'Pending'],
  SUCCEEDED: ['Выполнено', 'Completed'],
  FAILED: ['Ошибка', 'Failed'],
  SKIPPED: ['Пропущено', 'Skipped'],
  unavailable: ['Нет доступа', 'Unavailable'],
  expired: ['План устарел. Подготовьте новый предпросмотр.', 'This plan expired. Prepare a new preview.'],
  partial: [
    'Строки с ошибками будут пропущены. Для исправлений создайте новый план.',
    'Rows with errors will be skipped. Preview corrections in a new plan.',
  ],
  conflict: ['Запись уже изменена', 'Record changed'],
  denied: ['Недостаточно прав', 'Permission denied'],
  parent: ['Не выполнена родительская строка', 'Parent row failed'],
  missing: ['Задача недоступна', 'Issue unavailable'],
  sprint: ['Сначала снимите задачу со спринта', 'Remove the issue from the sprint first'],
} as const

function Row({ row, names }: { row: BatchItem; names: Record<string, string> }) {
  const t = useText(words)
  const issue = useText(issueText)
  function render(v: unknown): string {
    if (v == null || v === '') return '—'
    if (Array.isArray(v)) return v.map(render).join(', ') || '—'
    if (typeof v === 'boolean') return t(v ? 'yes' : 'no')
    if (typeof v === 'object') return JSON.stringify(v)
    if (v === 'ACTIVE' || v === 'TRASH' || v === 'ARCHIVED') return t(v)
    return Object.hasOwn(names, String(v)) ? names[String(v)]! : String(v)
  }
  const entry = row.preview
  const order = entry?.after.work_action
    ? ['external_id', 'work_action', 'summary', 'team_id', 'status_id', 'transition_path', 'type_id']
    : ['project_id', 'security_level_id', 'parent_id', 'type_id', 'status_id']
  const priority = (key: string) => (order.includes(key) ? order.indexOf(key) : order.length)
  const fields = entry
    ? [...new Set([...Object.keys(entry.before), ...Object.keys(entry.after)])]
        .filter(
          (k) => entry.after.work_action !== 'CREATE' || (entry.after[k] != null && entry.after[k] !== false),
        )
        .filter((k) => JSON.stringify(entry.before[k]) !== JSON.stringify(entry.after[k]))
        .sort((a, b) => priority(a) - priority(b))
    : []
  const code = row.error_code
  const errors: Record<string, keyof typeof words> = {
    STALE_VERSION: 'conflict',
    FORBIDDEN: 'denied',
    PARENT_FAILED: 'parent',
    NOT_FOUND: 'missing',
    KEY_EXISTS: 'duplicateKey',
    UNKNOWN_KEY: 'unknownKey',
    KEY_UNAVAILABLE: 'unavailableKey',
    INVALID_SUMMARY: 'missingSummary',
    TYPE_REQUIRED: 'missingType',
    UNAVAILABLE_TYPE: 'missingType',
    TRANSITION_REQUIRED: 'transition',
    CONVERSION_REQUIRED: 'conversion',
    REMOVE_FROM_ACTIVE_SPRINT: 'sprint',
    REMOVE_FROM_SPRINT: 'sprint',
    SECURITY_MAPPING_REQUIRED: 'secure',
    READERS_WOULD_EXPAND: 'wider',
    REPARENT_CHILDREN: 'reparent',
    MAPPING_REQUIRED: 'mapping',
    MAPPING_CHANGED: 'mappingChanged',
    NOT_ON_TEAM_BOARD: 'boardMissing',
    RESOLUTION_REQUIRED: 'needResolution',
    CLONE_RELEASED_FIX: 'clone',
  }
  return (
    <article className="batch-row">
      <div className="batch-index">
        <strong>
          {row.row_number} · {row.key ?? (entry ? '＋' : t('unavailable'))}
        </strong>
        <span className={'small ' + (code ? 'field-error' : 'muted')}>
          {entry && !code ? t('READY') : t(row.state)}
        </span>
      </div>
      <div className="batch-values">
        {code && (
          <span className="field-error">
            {errors[code] ? t(errors[code]!) + ' · ' : ''}
            {code}
          </span>
        )}
        {entry &&
          fields.map((field) => (
            <div key={field}>
              <span className="small muted">
                {Object.hasOwn(words, field)
                  ? t(field as keyof typeof words)
                  : Object.hasOwn(issueText, field)
                    ? issue(field as keyof typeof issueText)
                    : (names[field] ?? field)}
              </span>
              <div className="batch-change">
                <span aria-label={t('old')}>{render(entry.before[field])}</span>
                <ArrowRight size={15} aria-hidden />
                <strong aria-label={t('next')}>
                  {field === 'work_action' &&
                  ['CREATE', 'UPDATE', 'KEEP'].includes(String(entry.after[field]))
                    ? t(entry.after[field] as 'CREATE' | 'UPDATE' | 'KEEP')
                    : render(entry.after[field])}
                </strong>
              </div>
            </div>
          ))}
        {entry && !fields.length && !entry.lost_fields.length && (
          <span className="muted">{t('noChange')}</span>
        )}
        {!!entry?.lost_fields.length && (
          <p className="field-error">
            {t('lost')} · {entry.lost_fields.join(', ')}
          </p>
        )}
        {entry && entry.access_change !== 'UNCHANGED' && (
          <span className="small">
            {t('access')} · {t(entry.access_change)}
          </span>
        )}
      </div>
    </article>
  )
}

function Counts({ page }: { page: BatchPage }) {
  const t = useText(words)
  return (
    <div className="batch-counts">
      <strong>{t(page.operation)}</strong>
      {(['total', 'pending', 'succeeded', 'failed', 'skipped'] as const).map((k) => (
        <span key={k}>
          {t(k === 'succeeded' ? 'success' : k)} <b>{page[k]}</b>
        </span>
      ))}
    </div>
  )
}

function Details({ plan, names = {} }: { plan: BatchPage; names?: Record<string, string> }) {
  const t = useText(words)
  const rows = usePages<BatchItem>('/batches/' + plan.id, true, (items) =>
    plan.job_id && items.some((r) => r.state === 'PENDING') ? 1500 : false,
  )
  const page = (rows.data?.pages[0] as BatchPage | undefined) ?? plan
  const report = page.source_report ?? plan.source_report
  const entries = rows.items.length ? rows.items : plan.data
  const labels = { ...names }
  for (const item of entries) if (item.issue_id && item.key) labels[item.issue_id] = item.key
  return (
    <>
      <Counts page={page} />
      {report && <SourceReport report={report} />}
      {rows.isError && <Problem reason={rows.error} retry={() => void rows.refetch()} />}
      {page.state === 'EXPIRED' && <p role="alert">{t('expired')}</p>}
      {page.state === 'PREVIEW' && !!page.failed && <div className="note warning">{t('partial')}</div>}
      <div className="batch-rows" tabIndex={0}>
        {entries.map((row) => (
          <Row key={row.row_number} names={labels} row={row} />
        ))}
        <More list={rows} />
      </div>
    </>
  )
}

export function BatchReview({
  plan,
  back,
  close,
  names,
}: {
  plan: BatchPage
  back: () => void
  close: () => void
  names?: Record<string, string>
}) {
  const t = useText(words)
  const { locale } = useLocale()
  const { path, session } = useSite()
  const navigate = useNavigate()
  const invalidate = useInvalidate()
  const accept = useCommand<Accepted>(async (job) => {
    await invalidate('/jobs', '/batches/')
    close()
    navigate(path('/admin/jobs?job=' + job.job_id))
  })
  return (
    <Dialog title={t('preview')} onClose={close} size="wide" busy={accept.isPending}>
      <form
        className="dialog-form"
        onKeyDown={requireConfirmation}
        onSubmit={(event) => {
          event.preventDefault()
          if (!accept.isPending && plan.pending)
            accept.mutate({
              path: '/batches/' + plan.id + '/execute',
              options: { method: 'POST', version: plan.version, body: { confirm: true } },
            })
        }}
      >
        <Details plan={plan} names={names} />
        <span className="muted small">
          {t('expires')} {formatDate(plan.expires_at, locale, session.user.timezone, true)}
        </span>
        {accept.isError && <Problem reason={accept.error} />}
        <div className="dialog-actions">
          <button className="button" type="button" onClick={back} disabled={accept.isPending}>
            {t('back')}
          </button>
          <Submit
            busy={accept.isPending}
            disabled={!plan.pending}
            danger={plan.operation === 'DELETE'}
            icon={ClipboardCheck}
          >
            {t('confirm')}
          </Submit>
        </div>
      </form>
    </Dialog>
  )
}

function Results({ url, close }: { url: string; close: () => void }) {
  const t = useText(words)
  const list = usePages<BatchItem>(url)
  const plan = list.data?.pages[0] as BatchPage | undefined
  return (
    <Dialog title={t('report')} onClose={close} size="wide">
      <div className="dialog-form">
        {list.isError ? (
          <Problem reason={list.error} retry={() => void list.refetch()} />
        ) : !plan ? (
          <Loading />
        ) : (
          <Details plan={plan} />
        )}
        <div className="dialog-actions">
          <button type="button" className="button compact" onClick={() => void list.refetch()}>
            <RefreshCw size={15} aria-hidden />
            {t('refresh')}
          </button>
        </div>
      </div>
    </Dialog>
  )
}

export function BatchResults({ url }: { url: string }) {
  const [open, setOpen] = useState(false)
  const t = useText(words)
  return (
    <>
      <button type="button" className="button compact" onClick={() => setOpen(true)}>
        <ClipboardCheck size={15} aria-hidden />
        {t('report')}
      </button>
      {open && <Results close={() => setOpen(false)} url={'/batches/' + url.split('/').at(-1)} />}
    </>
  )
}
