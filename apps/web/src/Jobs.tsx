import { SheetExport, useSheetAccounts } from './SheetExport'
import { exchangeText } from './exchange-text'
import { FeatureGate } from './features'
import { BatchResults } from './BatchReview'
import { lazy, Suspense, useState } from 'react'
import {
  ChartNoAxesCombined,
  CheckCircle2,
  Clock3,
  Download,
  FileSpreadsheet,
  GitBranch,
  RefreshCw,
  RotateCw,
  StopCircle,
} from 'lucide-react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import type { Accepted, Job, CsvExport } from '../../../packages/contracts/src/jobs.js'
import type { Project } from '../../../packages/contracts/src/types.js'
import { Loading } from './frame'
import { useLocale, useText, useTitle } from './locale'
import { useSite, usePages, useInvalidate, useCommand } from './work-context'
import { Blank, Cancel, Dialog, More, Problem, Submit } from './ui'
import { formatDate } from './projects'
import { teamText } from './team-text'
import { searchText } from './search-text'
import type { Column } from './search-model'
import './styles/jobs.css'

const JobReport = lazy(() => import('./ReportDialog').then((m) => ({ default: m.JobReport })))
const labels = {
  export: ['Экспорт CSV, XLSX…', 'Export CSV, XLSX…'],
  prepare: ['Подготовить файл', 'Prepare file'],
  delimiter: ['Разделитель', 'Delimiter'],
  comma: ['Запятая', 'Comma'],
  semicolon: ['Точка с запятой', 'Semicolon'],
  tab: ['Табуляция', 'Tab'],
  exportHint: [
    'В файл попадут только доступные задачи из проектов с правом на экспорт. Ссылка действует 15 минут.',
    'The file includes visible issues in projects you can export. The link lasts 15 minutes.',
  ],
  refresh: ['Обновить', 'Refresh'],
  empty: ['Фоновых заданий пока нет', 'No background jobs yet'],
  hint: [
    'Здесь появятся отчёты, выгрузки, массовые изменения и публикации процессов.',
    'Track reports, exports, bulk changes and workflow publications.',
  ],
  WORKFLOW: ['Публикация процесса', 'Workflow publication'],
  EXPORT: ['Выгрузка CSV', 'CSV export'],
  BATCH: ['Массовая операция', 'Bulk operation'],
  REPORT: ['Расчёт отчёта', 'Report calculation'],
  openReport: ['Открыть отчёт', 'Open report'],
  expiredReport: [
    'Запустите расчёт снова в исходном представлении.',
    'Run a new report from the original view.',
  ],
  reviewRows: [
    'Откройте результаты и подготовьте новый план для исправлений.',
    'Open row results and preview corrections in a new plan.',
  ],
  QUEUED: ['В очереди', 'Queued'],
  RUNNING: ['Выполняется', 'In progress'],
  FAILED: ['Ошибка', 'Failed'],
  SUCCEEDED: ['Выполнено', 'Complete'],
  CANCELLED: ['Отменено', 'Cancelled'],
  PARTIAL: ['Выполнено частично', 'Partially complete'],
  PREPARE: ['Подготовка данных', 'Preparing data'],
  SWITCH: ['Переключение схемы', 'Switching workflow'],
  FINISHED: ['Обработка завершена', 'Processing finished'],
  errors: ['Ошибок', 'Errors'],
  progress: ['Ход выполнения', 'Progress'],
  download: ['Скачать CSV', 'Download CSV'],
  expired: [
    'Ссылка недоступна. Подготовьте новую выгрузку из поиска.',
    'Link unavailable. Create a new export in search.',
  ],
  valid: ['Доступно до', 'Available until'],
  cancel: ['Отменить задание', 'Cancel job'],
  retry: ['Продолжить', 'Resume'],
  cancelHint: [
    'Задание остановится до следующей порции. Отменённая публикация сохранит исходную схему.',
    'The job stops before the next batch. Cancelling publication keeps the original workflow.',
  ],
  forbidden: [
    'Состав прав изменился. Проверьте доступ и запустите новое задание.',
    'Permissions changed. Check access and create a new job.',
  ],
  stale: [
    'Процесс изменился. Проверьте актуальную ревизию в настройках проекта.',
    'The workflow changed. Review the current version in project settings.',
  ],
  failed: [
    'Операция прервана. Можно продолжить с последней сохранённой позиции.',
    'The job was interrupted. You can resume at the last checkpoint.',
  ],
} as const

export function ExportControl({ jql, selected }: { jql: string; selected: Column[] }) {
  const t = useText(labels)
  const names = useText(searchText)
  const [open, setOpen] = useState(false)
  const x = useText(exchangeText)
  const [format, setFormat] = useState<CsvExport['format']>('CSV')
  const [delimiter, setDelimiter] = useState(';')
  const { path } = useSite()
  const navigate = useNavigate()
  const invalidate = useInvalidate()
  const access = usePages<Project>('/projects?permission=data.export&limit=1')
  const start = useCommand<Accepted>(async (job) => {
    await invalidate('/jobs')
    setOpen(false)
    navigate(path('/admin/jobs?job=' + job.job_id))
  })
  if (!access.items.length) return null
  return (
    <>
      <button
        type="button"
        className="button compact"
        onClick={() => {
          start.reset()
          setOpen(true)
        }}
      >
        <Download size={16} aria-hidden />
        {t('export')}
      </button>
      {open && (
        <Dialog title={t('export')} busy={start.isPending} onClose={() => setOpen(false)}>
          <form
            className="dialog-form"
            onSubmit={(e) => {
              e.preventDefault()
              if (!start.isPending)
                start.mutate({
                  path: '/exports',
                  options: {
                    method: 'POST',
                    body: { format, jql, columns: selected, ...(format === 'CSV' ? { delimiter } : {}) },
                  },
                })
            }}
          >
            <code className="filter-query">{jql}</code>
            <div className="export-columns">
              {selected.map((key) => (
                <span key={key} className="badge">
                  {names(key)}
                </span>
              ))}
            </div>
            <label className="field">
              {x('format')}
              <select
                className="control"
                data-focus
                value={format}
                onChange={(e) => setFormat(e.target.value as CsvExport['format'])}
              >
                {(['CSV', 'XLSX', 'DOCX', 'JSON', 'XML'] as const).map((f) => (
                  <option key={f} value={f}>
                    {f}
                  </option>
                ))}
              </select>
            </label>
            {format === 'CSV' && (
              <label className="field">
                {t('delimiter')}
                <select className="control" value={delimiter} onChange={(e) => setDelimiter(e.target.value)}>
                  <option value=";">{t('semicolon')}</option>
                  <option value=",">{t('comma')}</option>
                  <option value={'\t'}>{t('tab')}</option>
                </select>
              </label>
            )}
            <p className="small muted">{t('exportHint')}</p>
            {start.isError && <Problem reason={start.error} />}
            <div className="dialog-actions">
              <Cancel onClick={() => setOpen(false)} disabled={start.isPending} />
              <Submit busy={start.isPending} icon={FileSpreadsheet}>
                {t('prepare')}
              </Submit>
            </div>
          </form>
        </Dialog>
      )}
    </>
  )
}

const pending = (job: Job) => job.state === 'QUEUED' || job.state === 'RUNNING'
function JobRow({
  item,
  current,
  accounts,
}: {
  item: Job
  current: boolean
  accounts: ReturnType<typeof useSheetAccounts>
}) {
  const t = useText(labels)
  const { session } = useSite()
  const { locale } = useLocale()
  const [confirm, setConfirm] = useState<Job>()
  const [showReport, openReport] = useState(false)
  const invalidate = useInvalidate()
  const change = useCommand<Job>(async () => {
    setConfirm(undefined)
    await invalidate('/jobs', '/projects', '/schemes/', '/drafts/')
  })
  const command = (row: Job, action: 'cancel' | 'retry') => {
    if (!change.isPending)
      change.mutate({
        path: '/jobs/' + row.id + '/' + action,
        options: { method: 'POST', body: {}, version: row.version },
      })
  }
  const active = pending(item)
  const Icon =
    item.kind === 'EXPORT' ? FileSpreadsheet : item.kind === 'REPORT' ? ChartNoAxesCombined : GitBranch
  const failure =
    item.kind === 'REPORT' && item.error_code === 'LINK_EXPIRED'
      ? 'expiredReport'
      : item.kind === 'BATCH' && item.phase === 'FINISHED'
        ? 'reviewRows'
        : item.error_code === 'FORBIDDEN'
          ? 'forbidden'
          : item.error_code === 'WORKFLOW_CHANGED'
            ? 'stale'
            : 'failed'
  const kind = item.kind === 'EXPORT' ? t('EXPORT').replace('CSV', item.format ?? 'CSV') : t(item.kind)
  const title = kind + ' · ' + item.id.slice(0, 8)
  const date = (v: string) => formatDate(v, locale, session.user.timezone, true)
  return (
    <li className="job-row" aria-current={current ? 'true' : undefined}>
      <span className="job-icon">
        <Icon size={20} aria-hidden />
      </span>
      <div className="job-main">
        <div className="job-detail">
          <strong>{kind}</strong>
          <span className={'job-badge job-' + item.state} role="status">
            {item.state === 'SUCCEEDED' && <CheckCircle2 size={13} aria-hidden />}
            {t(item.state)}
          </span>
        </div>
        <div className="small muted">
          <time dateTime={item.created_at}>{date(item.created_at)}</time> · {item.id.slice(0, 8)}
        </div>
        {active && (
          <div className="job-progress">
            <progress value={item.progress} max={100} aria-label={t('progress')} />
            <span>
              {item.progress}% · {t(item.phase)}
            </span>
          </div>
        )}
        {item.error_count > 0 && (
          <p className="small">
            {t('errors')} · {item.error_count}. {t(failure)}
          </p>
        )}
        {(item.kind === 'EXPORT' || item.kind === 'REPORT') && item.state === 'SUCCEEDED' && (
          <p className="small muted">
            {item.result_expires_at
              ? t('valid') + ' ' + date(item.result_expires_at)
              : t(item.kind === 'REPORT' ? 'expiredReport' : 'expired')}
          </p>
        )}
      </div>
      <div className="job-actions">
        {active && (
          <button
            type="button"
            className="button compact"
            onClick={() => {
              change.reset()
              setConfirm(item)
            }}
          >
            <StopCircle size={16} aria-hidden />
            {t('cancel')}
          </button>
        )}
        {item.state === 'FAILED' && failure === 'failed' && (
          <button
            className="button compact"
            type="button"
            disabled={change.isPending}
            onClick={() => command(item, 'retry')}
          >
            <RotateCw size={16} aria-hidden />
            {t('retry')}
          </button>
        )}
        {item.kind === 'BATCH' && item.result_url && <BatchResults url={item.result_url} />}
        {item.kind === 'REPORT' && item.result_url && (
          <FeatureGate module="REPORTS">
            <button type="button" className="button compact" onClick={() => openReport(true)}>
              {t('openReport')}
            </button>
            {showReport && (
              <Suspense fallback={<Loading />}>
                <JobReport id={item.id} close={() => openReport(false)} />
              </Suspense>
            )}
          </FeatureGate>
        )}
        {item.kind === 'EXPORT' && item.result_url && (
          <>
            <a className="button compact" href={item.result_url} download>
              <Download size={16} aria-hidden />
              {t('download').replace('CSV', item.format ?? 'CSV')}
            </a>
            {accounts.length > 0 && <SheetExport id={item.id} accounts={accounts} />}
          </>
        )}
      </div>
      {change.isError && !confirm && <Problem reason={change.error} />}
      {confirm && (
        <Dialog
          title={t('cancel')}
          size="small"
          busy={change.isPending}
          onClose={() => setConfirm(undefined)}
        >
          <form
            className="dialog-form"
            onSubmit={(e) => {
              e.preventDefault()
              command(confirm, 'cancel')
            }}
          >
            <strong>{title}</strong>
            <p>{t('cancelHint')}</p>
            {change.isError && <Problem reason={change.error} />}
            <div className="dialog-actions">
              <Cancel onClick={() => setConfirm(undefined)} disabled={change.isPending} />
              <Submit busy={change.isPending} danger>
                {t('cancel')}
              </Submit>
            </div>
          </form>
        </Dialog>
      )}
    </li>
  )
}

export default function Jobs() {
  const t = useText(labels)
  const team = useText(teamText)
  const search = useText(searchText)
  const { path } = useSite()
  const [params] = useSearchParams()
  const selected = params.get('job')
  const rows = usePages<Job>('/jobs?limit=30', true, (items) => {
    if (items.some(pending)) return 1300
    const next = Math.min(
      ...items.map((j) => (j.result_expires_at ? Date.parse(j.result_expires_at) : Infinity)),
    )
    return Number.isFinite(next) ? Math.max(1000, next - Date.now() + 100) : false
  })
  const accounts = useSheetAccounts(rows.items.some((item) => item.kind === 'EXPORT' && !!item.result_url))
  useTitle(team('jobs'))
  return (
    <section className="page jobs-page">
      <header className="page-head">
        <h1>{team('jobs')}</h1>
        <button
          type="button"
          className="button compact"
          onClick={() => void rows.refetch()}
          disabled={rows.isFetching}
        >
          <RefreshCw size={16} aria-hidden className={rows.isFetching ? 'spin' : ''} />
          {t('refresh')}
        </button>
      </header>
      {rows.isPending ? (
        <Loading />
      ) : rows.isError ? (
        <Problem reason={rows.error} retry={() => void rows.refetch()} />
      ) : !rows.items.length ? (
        <Blank title={t('empty')} icon={Clock3} hint={t('hint')}>
          <Link className="button compact" to={path('/search')}>
            {search('search')}
          </Link>
        </Blank>
      ) : (
        <>
          <ul className="job-list">
            {rows.items.map((item) => (
              <JobRow key={item.id} item={item} current={item.id === selected} accounts={accounts} />
            ))}
          </ul>
          <More list={rows} />
        </>
      )}
    </section>
  )
}
