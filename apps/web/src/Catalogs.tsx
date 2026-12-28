import { Pencil, Plus } from 'lucide-react'
import { useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import type { CatalogEntry, CatalogKind } from '../../../packages/contracts/src/dictionaries.js'
import type { Category } from '../../../packages/contracts/src/types.js'
import { Loading } from './frame'
import { common, useText, useTitle } from './locale'
import { teamText } from './team-text'
import { canManageTeam } from './organization'
import { failure } from './identity'
import { useProjects } from './project-context'
import { useSite, useInvalidate, useCommand, usePages } from './work-context'
import { Cancel, Dialog, More, Problem, Submit } from './ui'
import FieldSettings from './FieldSettings'
import './styles/catalogs.css'

const labels = {
  kind: ['Справочник', 'Catalog'],
  types: ['Типы задач', 'Issue types'],
  statuses: ['Статусы', 'Statuses'],
  priorities: ['Приоритеты', 'Priorities'],
  resolutions: ['Резолюции', 'Resolutions'],
  scope: ['Проект', 'Project'],
  any: ['Все проекты', 'All projects'],
  activity: ['Активность', 'Activity'],
  active: ['Активные', 'Active'],
  hidden: ['Неактивные', 'Inactive'],
  all: ['Все значения', 'All values'],
  retired: ['Неактивно', 'Inactive'],
  usage: ['Задач', 'Issues'],
  projects: ['Проектов', 'Projects'],
  hint: [
    'Счётчики учитывают только доступные вам задачи. Неактивные значения остаются в истории.',
    'Counts include only issues you can access. Inactive values remain in the history.',
  ],
  create: ['Добавить значение', 'Add entry'],
  edit: ['Изменить значение', 'Edit entry'],
  enabled: ['Значение активно', 'Entry active'],
  code: ['Код', 'Code'],
  name: ['Название на русском', 'Russian name'],
  english: ['Название на английском', 'English name'],
  position: ['Порядок', 'Order'],
  level: ['Уровень задачи', 'Issue level'],
  category: ['Категория', 'Category'],
  TODO: ['К выполнению', 'To do'],
  IN_PROGRESS: ['В работе', 'In progress'],
  DONE: ['Готово', 'Done'],
  sub: ['Подзадача', 'Subtask'],
  standard: ['Стандартная', 'Standard'],
  epic: ['Эпик', 'Epic'],
  parent: ['Разрешить родителя уровня эпика', 'Allow an epic parent'],
  conflict: [
    'Код зарезервирован или уже занят. Выберите другой код.',
    'This code is reserved or in use. Choose another one.',
  ],
  inUse: [
    'Проверьте привязки к проектам и процессам. Нельзя нарушить действующую схему, отключить основной приоритет или последнюю резолюцию.',
    'Review the active workflows and projects. The default priority and the last resolution must stay active.',
  ],
  saved: ['Справочник обновлён', 'Catalog updated'],
  empty: ['Значений с такими условиями нет', 'No matching entries'],
} as const
const kinds = ['types', 'statuses', 'priorities', 'resolutions'] as const
const categories = ['TODO', 'IN_PROGRESS', 'DONE'] as const
type EditorProps = { kind: CatalogKind; listPath: string; entry?: CatalogEntry; close: () => void }
function CatalogEditor({ kind, listPath, entry, close }: EditorProps) {
  const t = useText(labels)
  const base = useText(common)
  const { notify, key } = useSite()
  const cache = useQueryClient()
  const invalidate = useInvalidate()
  const [code, setCode] = useState(entry?.code ?? '')
  const [name, setName] = useState(entry?.name ?? '')
  const [english, setEnglish] = useState(entry?.name_en ?? '')
  const [active, setActive] = useState(entry?.active ?? true)
  const [order, setOrder] = useState(entry?.position ?? 10)
  const [level, setLevel] = useState(entry?.level ?? 0)
  const [parent, setParent] = useState(entry?.parent_levels?.includes(1) ?? true)
  const [category, setCategory] = useState<Category>(entry?.category ?? 'TODO')
  const save = useCommand<CatalogEntry>(async () => {
    // Invalidation alone can reuse the first pending GET, which predates this write.
    await cache.cancelQueries({ queryKey: [...key, listPath], exact: true })
    await invalidate('/catalogs/', '/projects', '/issues/', '/boards/', '/search', '/home')
    close()
    notify(t('saved'))
  })
  function submit(e: FormEvent) {
    e.preventDefault()
    if (save.isPending) return
    const path = '/catalogs/' + kind
    const fields = {
      name: name.trim(),
      name_en: english.trim(),
      position: order,
      ...(kind === 'types' && {
        level,
        parent_levels: level === -1 ? [0] : level === 0 && parent ? [1] : [],
      }),
      ...(kind === 'statuses' && { category }),
    }
    save.mutate(
      entry
        ? {
            path: path + '/' + entry.id,
            options: { method: 'PATCH', version: entry.version, body: { ...fields, active } },
          }
        : { path, options: { method: 'POST', body: { ...fields, code } } },
    )
  }
  return (
    <Dialog title={t(entry ? 'edit' : 'create') + ' · ' + t(kind)} onClose={close} busy={save.isPending}>
      <form className="dialog-form" onSubmit={submit}>
        <div className="grid-pair">
          <label className="field">
            {t('code')}
            <input
              className="control"
              disabled={!!entry}
              data-focus={!entry || undefined}
              autoComplete="off"
              value={code}
              required
              pattern="[A-Z][A-Z0-9_]*"
              maxLength={64}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
            />
          </label>
          <label className="field">
            {t('position')}
            <input
              className="control"
              required
              type="number"
              min={0}
              max={1000000}
              value={order}
              onChange={(e) => setOrder(Number(e.target.value))}
            />
          </label>
        </div>
        <label className="field">
          {t('name')}
          <input
            className="control"
            required
            maxLength={120}
            data-focus={!!entry || undefined}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label className="field">
          {t('english')}
          <input
            className="control"
            required
            maxLength={120}
            value={english}
            onChange={(e) => setEnglish(e.target.value)}
          />
        </label>
        {kind === 'types' && (
          <>
            <label className="field">
              {t('level')}
              <select className="control" value={level} onChange={(e) => setLevel(Number(e.target.value))}>
                <option value={-1}>{t('sub')}</option>
                <option value={0}>{t('standard')}</option>
                <option value={1}>{t('epic')}</option>
              </select>
            </label>
            {level === 0 && (
              <label className="check">
                <input type="checkbox" checked={parent} onChange={(e) => setParent(e.target.checked)} />
                {t('parent')}
              </label>
            )}
          </>
        )}
        {kind === 'statuses' && (
          <label className="field">
            {t('category')}
            <select
              className="control"
              value={category}
              onChange={(e) => setCategory(e.target.value as Category)}
            >
              {categories.map((c) => (
                <option key={c} value={c}>
                  {t(c)}
                </option>
              ))}
            </select>
          </label>
        )}
        {entry && (
          <label className="check">
            <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
            {t('enabled')}
          </label>
        )}
        {save.isError && (
          <Problem reason={save.error}>
            {failure(save.error).status === 409 ? t(entry ? 'inUse' : 'conflict') : undefined}
          </Problem>
        )}
        <div className="dialog-actions">
          <Cancel disabled={save.isPending} onClick={close} />
          <Submit busy={save.isPending} disabled={!name.trim() || !english.trim()}>
            {base('save')}
          </Submit>
        </div>
      </form>
    </Dialog>
  )
}

export default function Catalogs() {
  const t = useText(labels)
  const team = useText(teamText)
  const { tenant } = useSite()
  const allowed = canManageTeam(tenant.role)
  const projects = useProjects()
  const [kind, setKind] = useState<CatalogKind>('types')
  const [project, setProject] = useState('')
  const [active, setActive] = useState('true')
  const [edit, setEdit] = useState<CatalogEntry | 'new' | null>(null)
  const path =
    '/catalogs/' +
    kind +
    '?limit=50' +
    (active ? '&active=' + active : '') +
    (project ? '&project_id=' + project : '')
  const items = usePages<CatalogEntry>(path, allowed)
  useTitle(team('catalogs'))
  if (!allowed) return <Problem reason={{ status: 403 }} />
  return (
    <div className="catalog-page">
      <header className="page-head">
        <h1>{team('catalogs')}</h1>
        <button className="button primary" type="button" onClick={() => setEdit('new')}>
          <Plus size={16} />
          {t('create')}
        </button>
      </header>
      <div className="catalog-selectors">
        <label className="field">
          {t('kind')}
          <select
            className="control"
            value={kind}
            onChange={(e) => {
              setKind(e.target.value as CatalogKind)
              setActive('true')
            }}
          >
            {kinds.map((k) => (
              <option key={k} value={k}>
                {t(k)}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          {t('scope')}
          <select className="control" value={project} onChange={(e) => setProject(e.target.value)}>
            <option value="">{t('any')}</option>
            {projects.items.map((p) => (
              <option key={p.id} value={p.id}>
                {p.key} · {p.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          {t('activity')}
          <select className="control" value={active} onChange={(e) => setActive(e.target.value)}>
            <option value="true">{t('active')}</option>
            <option value="false">{t('hidden')}</option>
            <option value="">{t('all')}</option>
          </select>
        </label>
      </div>
      <More list={projects} />
      <p className="muted small">{t('hint')}</p>
      {items.isPending ? (
        <Loading />
      ) : items.isError ? (
        <Problem reason={items.error} retry={() => void items.refetch()} />
      ) : !items.items.length ? (
        <p className="note">{t('empty')}</p>
      ) : (
        <ul className="catalog-list">
          {items.items.map((item) => (
            <li key={item.id}>
              <span className="catalog-order" title={t('position')}>
                {item.position}
              </span>
              <div>
                <strong>{item.name}</strong>
                <div className="muted small">
                  {item.name_en} · <code>{item.code}</code>
                </div>
              </div>
              <div className="catalog-info">
                {!item.active && <span className="badge">{t('retired')}</span>}
                {item.category && <span className="badge">{t(item.category)}</span>}
                {item.level !== undefined && (
                  <span className="badge">
                    {t(item.level < 0 ? 'sub' : item.level === 0 ? 'standard' : 'epic')}
                  </span>
                )}
                <span className="muted small">
                  {t('usage')} · {item.usage.issues} · {t('projects')} · {item.usage.projects}
                </span>
              </div>
              <button
                type="button"
                className="icon-button"
                aria-label={t('edit') + ' · ' + item.name}
                title={t('edit')}
                onClick={() => setEdit(item)}
              >
                <Pencil size={16} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <More list={items} />
      <FieldSettings />
      {edit && (
        <CatalogEditor
          kind={kind}
          listPath={path}
          entry={edit === 'new' ? undefined : edit}
          close={() => setEdit(null)}
        />
      )}
    </div>
  )
}
