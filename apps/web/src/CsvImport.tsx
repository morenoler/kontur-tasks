import {ordinaryType} from '../../../packages/contracts/src/ops-options.js'
import { Download, FileUp, SearchCheck } from 'lucide-react'
import { useMemo, useRef, useState } from 'react'
import {
  CsvError,
  readCsv,
  csvCell,
  csvColumns,
  type CsvColumn,
  type CsvMapping,
} from '../../../packages/contracts/src/csv'
import type { BatchPage, ImportCsv } from '../../../packages/contracts/src/batches.js'
import type { ProjectDetail } from '../../../packages/contracts/src/types.js'
import { SourceImport } from './SourceImport'
import { BatchReview } from './BatchReview'
import { failure } from './identity'
import { useCatalogLabel, useOrganizationPermissions } from './project-context'
import { useText } from './locale'
import { Cancel, Dialog, Problem, Submit, requireConfirmation } from './ui'
import { useCommand } from './work-context'

const words = {
  title: ['Импорт CSV', 'Import CSV'],
  file: ['Файл CSV в UTF-8', 'UTF-8 CSV file'],
  sample: ['Скачать пример CSV', 'Download sample CSV'],
  product: ['Подготовить выпуск', 'Prepare release'],
  reviewNotes: ['Проверить описание изменений', 'Review release notes'],
  hint: [
    'Первая строка содержит названия колонок. До 10 000 записей и 512 КиБ.',
    'The first row contains column names. Up to 10,000 records and 512 KiB.',
  ],
  mode: ['Режим', 'Mode'],
  create: ['Создать задачи', 'Create issues'],
  upsert: ['Обновить по ключу или создать', 'Update by key or create'],
  confirm: [
    'Для неизвестных ключей создать задачи с новыми номерами',
    'Create issues with new numbers for unknown keys',
  ],
  delimiter: ['Разделитель', 'Delimiter'],
  comma: ['Запятая', 'Comma'],
  semi: ['Точка с запятой', 'Semicolon'],
  tab: ['Табуляция', 'Tab'],
  fallback: ['Тип по умолчанию', 'Default type'],
  choose: ['Из файла', 'From file'],
  map: ['Сопоставление колонок', 'Column mapping'],
  records: ['Записей', 'Records'],
  skip: ['Не загружать', 'Skip column'],
  review: ['Проверить импорт', 'Review import'],
  details: [
    'Для иерархии укажите внешний ID и ID родителя. Даты вводите в формате ГГГГ-ММ-ДД, метки разделяйте символом |.',
    'Use an external ID and parent ID for hierarchies. Enter dates as YYYY-MM-DD and separate labels with |.',
  ],
  replace: [
    'Пустые ячейки сопоставленных колонок могут очистить данные. Проверьте изменения в предпросмотре.',
    'Blank mapped cells can clear values. Check the preview before applying.',
  ],
  tooLarge: ['Размер файла превышает 512 КиБ.', 'The file exceeds 512 KiB.'],
  encoding: ['Не удалось прочитать файл. Сохраните его в UTF-8.', 'Cannot read this file. Save it as UTF-8.'],
  invalid: ['Проверьте разделитель, заголовки и кавычки.', 'Check delimiter, headers and quotation marks.'],
  duplicate: ['Сопоставьте поле только с одной колонкой.', 'Map each field to a single column.'],
  row: ['Номер записи', 'Record number'],
  PARENT_CYCLE: ['Цикл в связях с родителями.', 'Cyclic parent references.'],
  PARENT_MISSING: ['ID родителя отсутствует в файле.', 'A parent ID is missing from the file.'],
  DUPLICATE_ID: ['Внешний ID повторяется.', 'Duplicate external ID.'],
  DUPLICATE_KEY: ['Ключ задачи повторяется.', 'Duplicate issue key.'],
  BATCH_SIZE: ['Допускается до 10 000 записей.', 'Up to 10,000 records are allowed.'],
  INVALID_HEADER: [
    'Названия колонок должны быть заполнены и уникальны.',
    'Column names must be present and unique.',
  ],
  EMPTY_FILE: ['Добавьте заголовок и хотя бы одну запись.', 'Include a header and at least one record.'],
} as const
const labels = {
  key: ['Ключ', 'Key'],
  external_id: ['Внешний ID', 'External ID'],
  parent_external_id: ['ID родителя', 'Parent ID'],
  type: ['Тип', 'Type'],
  summary: ['Название', 'Summary'],
  description: ['Описание', 'Description'],
  status: ['Статус', 'Status'],
  priority: ['Приоритет', 'Priority'],
  assignee: ['Исполнитель', 'Assignee'],
  labels: ['Метки', 'Labels'],
  start_date: ['Дата начала', 'Start date'],
  due_date: ['Срок', 'Due date'],
  points: ['Оценка в баллах', 'Points'],
  flagged: ['Флаг', 'Flagged'],
  original_seconds: ['Оценка в секундах', 'Original seconds'],
  remaining_seconds: ['Остаток в секундах', 'Remaining seconds'],
} as const satisfies Record<CsvColumn, readonly [string, string]>

function suggest(header: string) {
  const key = header.toLowerCase()
  return csvColumns.find((c) => [c, ...labels[c]].some((v) => v.toLowerCase() === key)) ?? ''
}
type Delimiter = ImportCsv['delimiter']
function Sample({ types, delimiter }: { types: ProjectDetail['types']; delimiter: Delimiter }) {
  const t = useText(words)
  const name = useText(labels)
  const parent = types.find((row) => row.level === 0)
  const child = types.find((row) => row.level === -1)
  if (!parent) return null
  const rows = child
    ? [
        [name('external_id'), name('parent_external_id'), name('type'), name('summary')],
        ['release', '', parent.code, t('product')],
        ['notes', 'release', child.code, t('reviewNotes')],
      ]
    : [
        [name('type'), name('summary')],
        [parent.code, t('product')],
      ]
  const data = '\uFEFF' + rows.map((row) => row.map(csvCell).join(delimiter) + '\r\n').join('')
  return (
    <div>
      <a
        className="button compact"
        href={'data:text/csv;charset=utf-8,' + encodeURIComponent(data)}
        download="issues.csv"
      >
        <Download size={15} />
        {t('sample')}
      </a>
    </div>
  )
}
function parse(text: string | null, delimiter: Delimiter) {
  if (text === null) return null
  try {
    return readCsv(text, delimiter)
  } catch (error) {
    return error instanceof CsvError ? error : new CsvError('ENCODING')
  }
}
function ImportForm({ project, close }: { project: ProjectDetail; close: () => void }) {
  const t = useText(words),
    name = useText(labels),
    label = useCatalogLabel()
  const [delimiter, change] = useState<Delimiter>(';')
  const [mode, setMode] = useState<ImportCsv['mode']>('CREATE')
  const [text, setText] = useState<string | null>(null)
  const [fields, setFields] = useState<Record<string, string>>({})
  const [error, fail] = useState<'encoding' | 'tooLarge' | null>(null)
  const [review, show] = useState<BatchPage | null>(null)
  const [reading, busy] = useState(false)
  const generation = useRef(0)
  const check = useCommand<BatchPage>(show)
  const result = useMemo(() => parse(text, delimiter), [text, delimiter])
  const table = result instanceof CsvError ? null : result
  const links = table?.headers.map((h) => (Object.hasOwn(fields, h) ? fields[h]! : suggest(h))) ?? []
  const mapped = links.filter(Boolean)
  const duplicate = new Set(mapped).size !== mapped.length
  const mapping: CsvMapping = Object.fromEntries(
    links.flatMap((key, i) => (key ? [[key, table!.headers[i]!]] : [])),
  )
  const names: Record<string, string> = {}
  for (const item of [...project.priorities, ...project.statuses, ...project.types])
    names[item.id] = label(item)
  for (const item of project.members) names[item.id] = item.name
  const problem = check.isError ? failure(check.error).errors?.[0] : undefined
  const code = result instanceof CsvError ? result.code : problem?.code
  const row = result instanceof CsvError ? result.row : problem?.field.split('.')[1]
  const known = code && Object.hasOwn(words, code)
  async function load(file?: File) {
    const n = ++generation.current
    check.reset()
    fail(null)
    setText(null)
    setFields({})
    busy(false)
    if (!file) return
    if (file.size > 524288) {
      fail('tooLarge')
      return
    }
    busy(true)
    try {
      const data = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
      if (n !== generation.current) return
      let chosen = delimiter,
        count = 0
      for (const sep of [delimiter, ',', ';', '\t'] as const) {
        const parsed = parse(data, sep)
        if (parsed && !(parsed instanceof CsvError) && parsed.headers.length > count) {
          chosen = sep
          count = parsed.headers.length
        }
      }
      change(chosen)
      setText(data)
    } catch {
      if (n === generation.current) fail('encoding')
    } finally {
      if (n === generation.current) busy(false)
    }
  }
  return (
    <>
      <Dialog
        title={t('title')}
        onClose={close}
        busy={check.isPending}
        className={review ? 'batch-obscured' : ''}
      >
        <form
          className="dialog-form"
          onKeyDown={requireConfirmation}
          onChange={() => check.reset()}
          onSubmit={(event) => {
            event.preventDefault()
            if (!table || duplicate || !mapped.length || check.isPending || !text) return
            const data = new FormData(event.currentTarget)
            const body: ImportCsv = {
              csv: text,
              project_id: project.id,
              delimiter,
              mode,
              mapping,
              default_type_id: String(data.get('type') || '') || undefined,
              create_unknown: mode === 'UPSERT' && data.has('create'),
            }
            check.mutate({ path: '/imports/preview', options: { method: 'POST', body } })
          }}
        >
          <label className="field">
            {t('file')}
            <input
              type="file"
              required
              accept=".csv,text/csv"
              className="control"
              onChange={(e) => void load(e.target.files?.[0])}
            />
          </label>
          <span className="muted small">{t('hint')}</span>
          <Sample types={project.types} delimiter={delimiter} />
          <div className="csv-choices">
            <label className="field">
              {t('delimiter')}
              <select
                className="control"
                value={delimiter}
                onChange={(e) => {
                  setFields({})
                  change(e.target.value as Delimiter)
                }}
              >
                <option value=";">{t('semi')}</option>
                <option value=",">{t('comma')}</option>
                <option value={'\t'}>{t('tab')}</option>
              </select>
            </label>
            <label className="field">
              {t('fallback')}
              <select
                className="control"
                name="type"
                defaultValue={project.types.find((row) => row.level === 0)?.id ?? ''}
              >
                <option value="">{t('choose')}</option>
                {project.types.filter(ordinaryType).map((r) => (
                  <option key={r.id} value={r.id}>
                    {label(r)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label className="field">
            {t('mode')}
            <select
              className="control"
              value={mode}
              onChange={(e) => setMode(e.target.value as ImportCsv['mode'])}
            >
              <option value="CREATE">{t('create')}</option>
              <option value="UPSERT">{t('upsert')}</option>
            </select>
          </label>
          {mode === 'UPSERT' && (
            <>
              <label className="csv-confirm">
                <input type="checkbox" name="create" />
                {t('confirm')}
              </label>
              <small className="muted">{t('replace')}</small>
            </>
          )}
          {table && (
            <>
              <strong>
                {t('map')} · {t('records')} {table.rows.length}
              </strong>
              <small className="muted">{t('details')}</small>
              <div className="csv-columns">
                {table.headers.map((h, i) => (
                  <label key={h}>
                    <span>
                      {h}
                      <small aria-hidden className="muted">
                        {table.rows[0]?.[i]?.slice(0, 80)}
                      </small>
                    </span>
                    <select
                      className="control"
                      value={links[i]}
                      aria-label={h}
                      onChange={(e) => setFields({ ...fields, [h]: e.target.value })}
                    >
                      <option value="">{t('skip')}</option>
                      {csvColumns.map((c) => (
                        <option key={c} value={c}>
                          {name(c)}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
              </div>
            </>
          )}
          {(error || duplicate || code) && (
            <span className="field-error" role="alert">
              {error
                ? t(error)
                : duplicate
                  ? t('duplicate')
                  : known
                    ? t(code as keyof typeof words)
                    : t('invalid')}
              {row ? ' ' + t('row') + ' ' + row : ''}
            </span>
          )}
          {check.isError && !known && <Problem reason={check.error} />}
          <div className="dialog-actions">
            <Cancel onClick={close} disabled={check.isPending} />
            <Submit
              icon={SearchCheck}
              busy={check.isPending || reading}
              disabled={!table || duplicate || !mapped.length}
            >
              {t('review')}
            </Submit>
          </div>
        </form>
      </Dialog>
      {review && <BatchReview plan={review} names={names} close={close} back={() => show(null)} />}
    </>
  )
}

export function CsvImport({ project }: { project: ProjectDetail }) {
  const [open, show] = useState(false)
  const t = useText(words)
  const granted = useOrganizationPermissions().data?.permissions.includes('bulk.use')
  if (!granted || !project.permissions.some((p) => p === 'issue.create' || p === 'issue.edit')) return null
  return (
    <>
      <button type="button" className="button compact" onClick={() => show(true)}>
        <FileUp size={15} aria-hidden />
        {t('title')}
      </button>
      <SourceImport project={project} />
      {open && <ImportForm project={project} close={() => show(false)} />}
    </>
  )
}
