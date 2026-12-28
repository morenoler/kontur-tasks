import { CopyPlus, Split } from 'lucide-react'
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { IssueDetail } from '../../../packages/contracts/src/types.js'
import type { CloneInput, DerivedIssue, SplitInput } from '../../../packages/contracts/src/issues.js'
import type { SprintSummary } from '../../../packages/contracts/src/sprints.js'
import type { BoardCard } from './read-models'
import { failure } from './identity'
import { useLocale, useText } from './locale'
import { issueText } from './issue-text'
import { durationValue, secondsText } from './issue-model'
import { Cancel, Dialog, More, Problem, Submit } from './ui'
import { useCommand, useInvalidate, usePages, useSite } from './work-context'
import './styles/issue-derivatives.css'

const words = {
  clone: ['Клонировать', 'Clone'],
  cloned: ['Создана копия', 'Cloned issue'],
  copy: ['Копия', 'Copy'],
  name: ['Название новой задачи', 'New issue summary'],
  extras: ['Также скопировать', 'Also copy'],
  ATTACHMENTS: ['Проверенные вложения карточки и ссылки на файлы', 'Scanned card attachments and file links'],
  LINKS: ['Связи с доступными задачами', 'Links to accessible issues'],
  SUBTASKS: ['Подзадачи', 'Subtasks'],
  hint: [
    'Копия получит новый ключ и начальный статус. История, комментарии, голоса, трудозатраты и согласования останутся у оригинала.',
    'The copy gets a new key and initial status. History, comments, votes, time spent and approvals stay with the original.',
  ],
  split: ['Разделить', 'Split'],
  created: ['Выделена задача', 'Created issue'],
  source: ['Останется', 'Keep'],
  target: ['Новая задача', 'New issue'],
  destination: ['Размещение новой задачи', 'New issue placement'],
  backlog: ['Бэклог', 'Backlog'],
  active: ['Активный', 'Active'],
  future: ['Будущий', 'Planned'],
  timeHint: [
    'Время указывайте в формате 1ч 30м. Списанное время останется у исходной задачи.',
    'Use 1h 30m for time. Logged work stays on the original issue.',
  ],
  noEstimate: [
    'Оценка не задана. Обе задачи останутся без оценки.',
    'No estimate is set. Both issues will remain unestimated.',
  ],
  invalid: [
    'Введите неотрицательную часть в пределах исходной оценки.',
    'Enter a non-negative share up to the original estimate.',
  ],
  stale: [
    'Данные изменились. Проверьте актуальную задачу и размещение перед повтором.',
    'The data changed. Check the current issue and placement before retrying.',
  ],
} as const

function useDerivative(
  issue: Pick<IssueDetail, 'id' | 'version'>,
  kind: 'clone' | 'split',
  close: () => void,
) {
  const t = useText(words)
  const navigate = useNavigate()
  const { path, notify } = useSite()
  const invalidate = useInvalidate()
  const [version] = useState(issue.version)
  const save = useCommand<DerivedIssue>(async (result) => {
    close()
    await invalidate('/issues/', '/projects/', '/boards/', '/sprints/', '/search', '/home')
    notify(t(kind === 'clone' ? 'cloned' : 'created') + ' · ' + result.issue.key)
    if (kind === 'clone') navigate(path('/i/' + result.issue.key))
  })
  const stale = version !== issue.version || failure(save.error).status === 412
  const submit = (body: CloneInput | SplitInput) => {
    if (stale || save.isPending) return
    save.mutate(
      { path: '/issues/' + issue.id + '/' + kind, options: { method: 'POST', body, version } },
      { onError: () => void invalidate('/issues/', '/boards/', '/sprints/') },
    )
  }
  return {
    busy: save.isPending,
    stale,
    submit,
    problem: stale ? (
      <p className="conflict" role="alert">
        {t('stale')}
      </p>
    ) : save.isError ? (
      <Problem reason={save.error} />
    ) : null,
  }
}

export function CloneButton({ issue }: { issue: IssueDetail }) {
  const t = useText(words)
  const [open, setOpen] = useState(false)
  if (!issue.permissions.includes('issue.create') || issue.archived_at) return null
  return (
    <>
      <button type="button" className="button compact" onClick={() => setOpen(true)}>
        <CopyPlus size={16} aria-hidden />
        {t('clone')}
      </button>
      {open && <CloneDialog issue={issue} close={() => setOpen(false)} />}
    </>
  )
}

function CloneDialog({ issue, close }: { issue: IssueDetail; close: () => void }) {
  const t = useText(words)
  const [summary, setSummary] = useState(() =>
    Array.from(t('copy') + ' · ' + issue.summary)
      .slice(0, 255)
      .join(''),
  )
  const [include, setInclude] = useState<CloneInput['include']>([])
  const { busy, stale, problem, submit } = useDerivative(issue, 'clone', close)
  const invalid = !summary.trim() || [...summary.trim()].length > 255
  const choices: CloneInput['include'] = []
  if (issue.permissions.includes('file.add')) choices.push('ATTACHMENTS')
  if (issue.children.length && issue.type.level === 0) choices.push('SUBTASKS')
  if (issue.permissions.includes('issue.link') && (issue.links.length || include.includes('SUBTASKS')))
    choices.push('LINKS')
  return (
    <Dialog title={t('clone') + ' · ' + issue.key} onClose={close} busy={busy} size="small">
      <form
        className="dialog-form"
        onSubmit={(e) => {
          e.preventDefault()
          if (!invalid)
            submit({ summary: summary.trim(), include: include.filter((x) => choices.includes(x)) })
        }}
      >
        <label className="field">
          {t('name')}
          <input
            className="control"
            data-focus
            required
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
          />
        </label>
        {!!choices.length && (
          <div className="clone-options">
            <strong>{t('extras')}</strong>
            {choices.map((option) => (
              <label key={option} className="check">
                <input
                  type="checkbox"
                  checked={include.includes(option)}
                  onChange={(e) =>
                    setInclude(e.target.checked ? [...include, option] : include.filter((x) => x !== option))
                  }
                />
                {t(option)}
              </label>
            ))}
          </div>
        )}
        <p className="muted small">{t('hint')}</p>
        {problem}
        <footer className="dialog-actions">
          <Cancel onClick={close} disabled={busy} />
          <Submit busy={busy} disabled={invalid || stale}>
            {t('clone')}
          </Submit>
        </footer>
      </form>
    </Dialog>
  )
}

type SourceBoard = { id: string; version: number; canPlan: boolean }
const metrics = ['points', 'original_seconds', 'remaining_seconds'] as const
type Metric = (typeof metrics)[number]
type SplitProps = { issue: BoardCard; board: SourceBoard }
function SplitDialog({ issue, board, close }: SplitProps & { close: () => void }) {
  const t = useText(words)
  const label = useText(issueText)
  const { locale } = useLocale()
  const [initial] = useState(issue)
  const [origin] = useState(board)
  const [summary, setSummary] = useState('')
  const [sprint, select] = useState<SprintSummary>()
  const [values, setValues] = useState<Partial<Record<Metric, string>>>({})
  const { busy, stale, problem, submit } = useDerivative(issue, 'split', close)
  const path = '/boards/' + origin.id + '/sprints?limit=100&state='
  const active = usePages<SprintSummary>(path + 'ACTIVE', origin.canPlan)
  const planned = usePages<SprintSummary>(path + 'PLANNED', origin.canPlan)
  const choices = [...active.items, ...planned.items]
  const outdated =
    origin.version !== board.version ||
    (sprint && sprint.version !== choices.find((s) => s.id === sprint.id)?.version)
  const fields = metrics.filter((key) => initial[key] !== null)
  const estimates: SplitInput['estimates'] = {}
  const format = (key: Metric, n: number) =>
    key === 'points' ? n.toLocaleString(locale) : secondsText(n, locale)
  for (const key of fields) {
    const input = (values[key] ?? '').trim()
    const n =
      key === 'points'
        ? /^\d+(?:[.,]\d{1,2})?$/.test(input)
          ? Number(input.replace(',', '.'))
          : null
        : durationValue(input)
    if (n !== null && Number.isFinite(n) && n >= 0 && n <= initial[key]!) {
      const source = key === 'points' ? Number((initial[key]! - n).toFixed(2)) : initial[key]! - n
      estimates[key] = { source, created: n }
    }
  }
  const valid =
    !stale &&
    !outdated &&
    summary.trim() &&
    [...summary.trim()].length <= 255 &&
    fields.every((key) => estimates[key])
  return (
    <Dialog title={t('split') + ' · ' + issue.key} size="small" onClose={close} busy={busy}>
      <form
        className="dialog-form split-issue"
        onSubmit={(e) => {
          e.preventDefault()
          if (!valid) return
          const common = { board_id: origin.id, board_version: origin.version }
          const destination: SplitInput['destination'] = sprint
            ? { ...common, kind: 'SPRINT', sprint_id: sprint.id, sprint_version: sprint.version }
            : { ...common, kind: 'BACKLOG' }
          submit({ summary: summary.trim(), estimates, destination })
        }}
      >
        <label className="field">
          {t('name')}
          <input
            className="control"
            required
            data-focus
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
          />
        </label>
        {fields.map((key) => {
          const bad = !!values[key]?.trim() && !estimates[key]
          return (
            <div key={key} className="split-estimate">
              <strong>
                {label(key)} · {format(key, initial[key]!)}
              </strong>
              <label className="field">
                {t('target')}
                <input
                  className="control"
                  required
                  inputMode={key === 'points' ? 'decimal' : 'text'}
                  aria-invalid={bad}
                  aria-label={t('target') + ' · ' + label(key)}
                  value={values[key] ?? ''}
                  onChange={(e) => setValues({ ...values, [key]: e.target.value })}
                />
              </label>
              <div>
                <span>
                  {t('source')} · {initial.key}
                </span>
                <output>{estimates[key] ? format(key, estimates[key]!.source) : '—'}</output>
              </div>
              {bad && <small role="alert">{t('invalid')}</small>}
            </div>
          )
        })}
        {!fields.length && <p className="small muted">{t('noEstimate')}</p>}
        {fields.some((key) => key !== 'points') && <p className="small muted">{t('timeHint')}</p>}
        {origin.canPlan && (
          <>
            <label className="field">
              {t('destination')}
              <select
                className="control"
                value={sprint?.id ?? ''}
                onChange={(e) => select(choices.find((s) => s.id === e.target.value))}
              >
                <option value="">{t('backlog')}</option>
                {choices.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} · {t(s.state === 'ACTIVE' ? 'active' : 'future')}
                  </option>
                ))}
              </select>
            </label>
            {active.isError && <Problem reason={active.error} retry={() => void active.refetch()} />}
            {planned.isError && <Problem reason={planned.error} retry={() => void planned.refetch()} />}
            <More list={active} />
            <More list={planned} />
          </>
        )}
        {outdated && !stale ? (
          <p role="alert" className="conflict">
            {t('stale')}
          </p>
        ) : (
          problem
        )}
        <footer className="dialog-actions">
          <Cancel onClick={close} disabled={busy} />
          <Submit busy={busy} disabled={!valid}>
            {t('split')}
          </Submit>
        </footer>
      </form>
    </Dialog>
  )
}
export function SplitButton({ issue, board }: SplitProps) {
  const t = useText(words)
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        type="button"
        className="icon-button"
        aria-label={t('split') + ' · ' + issue.key}
        title={t('split')}
        onClick={() => setOpen(true)}
      >
        <Split size={16} aria-hidden />
      </button>
      {open && <SplitDialog issue={issue} board={board} close={() => setOpen(false)} />}
    </>
  )
}
