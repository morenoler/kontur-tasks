import { useMutation } from '@tanstack/react-query'
import { ArrowDown, ArrowUp, PanelsTopLeft, SlidersHorizontal } from 'lucide-react'
import { FeatureGate, useFeature } from './features'
import { useState } from 'react'
import { projectOrder, reorderVisible, safeOrder, safeView, sections, viewEnabled, type ProjectView, type QuietHours } from '../../../packages/contracts/src/navigation'
import type { Profile, ProjectDetail } from '../../../packages/contracts/src/types.js'
import { common, useText } from './locale'
import { errorKey } from './organization'
import { projectText } from './project-text'
import { searchText } from './search-text'
import { useIdentity } from './session'
import { teamText } from './team-text'
import { Cancel, Dialog, Problem, Submit, requireConfirmation } from './ui'
import { useCommand, useInvalidate, useSite } from './work-context'
import './styles/navigation-settings.css'

const copy = {
  personal: ['Меню и уведомления', 'Menu and notifications'],
  order: ['Порядок в боковом меню', 'Sidebar order'],
  up: ['Выше', 'Move up'],
  down: ['Ниже', 'Move down'],
  alerts: ['Уведомления в приложении', 'In-app notifications'],
  assigned: ['Назначение задачи', 'Issue assigned to me'],
  mentions: ['Упоминание в обсуждении', 'Mention in a discussion'],
  watching: ['Изменения задач под наблюдением', 'Changes to watched issues'],
  participating: ['События по правилам проекта', 'Project notification rules'],
  approvals: ['Приглашение к согласованию', 'Approval requests'],
  workflow: ['Изменение статуса по правилу процесса', 'Workflow status change'],
  email: ['Получать уведомления по электронной почте', 'Send notifications by email'],
  quiet: ['Тихие часы', 'Quiet hours'],
  start: ['Начало', 'Start'],
  end: ['Окончание', 'End'],
  quietHint: ['Расписание для внешних каналов. Уведомления в приложении остаются доступными.', 'Schedule for external channels. In-app notifications remain available.'],
  invalid: ['Укажите разное время начала и окончания.', 'Choose different start and end times.'],
  tabs: ['Вкладки проекта', 'Project tabs'],
  configure: ['Настроить вкладки', 'Configure tabs'],
  opening: ['Начальная вкладка', 'Default tab'],
  hint: ['По ссылке на конкретную вкладку всегда открывается именно она.', 'Direct links always open the requested tab.'],
  inactive: ['Сохранённая вкладка временно недоступна. Сейчас открывается', 'The saved tab is temporarily unavailable. The project now opens on'],
  changed: ['Настройки изменились. Загрузите свежую версию и проверьте порядок.', 'Settings changed. Load the latest version and review the order.'],
  reload: ['Загрузить изменения', 'Load changes'],
} as const

function Order<T extends string>({ items, label, change, title }: {
  items: T[]; label: (item: T) => string; change: (items: T[]) => void; title: string
}) {
  const t = useText(copy)
  function move(index: number, step: number) {
    const target = index + step
    if (target < 0 || target >= items.length) return
    const next = [...items]
    next.splice(target, 0, ...next.splice(index, 1))
    change(next)
  }
  return <fieldset className="nav-order">
    <legend>{title}</legend>
    <ol aria-live="polite">
      {items.map((item, index) => <li key={item}>
        <span>{label(item)}</span>
        <button className="icon-button" type="button" aria-disabled={index === 0}
          aria-label={t('up') + ' · ' + label(item)} onClick={() => move(index, -1)}><ArrowUp size={16} aria-hidden /></button>
        <button className="icon-button" type="button" aria-disabled={index === items.length - 1}
          aria-label={t('down') + ' · ' + label(item)} onClick={() => move(index, 1)}><ArrowDown size={16} aria-hidden /></button>
      </li>)}
    </ol>
  </fieldset>
}

function preferences(user: Profile) {
  const data = user.preferences
  const hours = data.quiet_hours as QuietHours | null | undefined
  return {
    sections: safeOrder(data.sections, sections), assigned: data.assigned !== false, mentions: data.mentions !== false,
    workflow: data.workflow !== false, approvals: data.approvals !== false,
    email: data.email === true,
    watching:data.watching!==false,participating:data.participating!==false,
    quiet_hours: hours ? { start: hours.start, end: hours.end } : null,
  }
}

function PersonalDialog({ close }: { close: () => void }) {
  const t = useText(copy)
  const team = useText(teamText)
  const projects = useText(projectText)
  const search = useText(searchText)
  const base = useText(common)
  const { api, session: { user }, notify } = useSite()
  const { refresh } = useIdentity()
  const labels = { home: team('greeting'), projects: projects('projects'), favorites: projects('favorites'), search: search('search') }
  const [initial, setInitial] = useState(user)
  const [draft, setDraft] = useState(() => preferences(user))
  const [hours, setHours] = useState(draft.quiet_hours ?? { start: '22:00', end: '08:00' })
  const quiet = draft.quiet_hours !== null
  const current = { ...draft, quiet_hours: quiet ? hours : null }
  const changed = JSON.stringify(preferences(initial)) !== JSON.stringify(current)
  const invalid = quiet && (!hours.start || !hours.end || hours.start === hours.end)
  const save = useMutation({
    mutationFn: () => api.updateProfile({ preferences: current }),
    onSuccess: async () => { await refresh(true); close(); notify(team('profileSaved')) },
    onError: reason => { if (errorKey(reason) === 'stale') void refresh() },
    gcTime: 0,
  })
  const stale = initial.version !== user.version || errorKey(save.error) === 'stale'
  function load() {
    const next = preferences(user)
    setInitial(user)
    setDraft(next)
    if (next.quiet_hours) setHours(next.quiet_hours)
    save.reset()
  }
  const allowed = changed && !invalid && !stale && !save.isPending
  return <Dialog title={t('personal')} onClose={close} busy={save.isPending}>
    <form className="dialog-form" onKeyDownCapture={requireConfirmation} onSubmit={event => {
      event.preventDefault()
      if (allowed) save.mutate()
    }}>
      <Order items={draft.sections} label={item => labels[item]} title={t('order')}
        change={sections => setDraft({ ...draft, sections })} />
      <fieldset className="alert-settings">
        <legend>{t('alerts')}</legend>
        {(['assigned', 'mentions', 'workflow', 'approvals', 'watching', 'participating'] as const).map(field => <label key={field}>
          <input type="checkbox" checked={draft[field]} onChange={event => setDraft({ ...draft, [field]: event.target.checked })} />
          {t(field)}
        </label>)}
      </fieldset>
      <FeatureGate module="CHANNELS"><div className="alert-settings">
        <label><input type="checkbox" checked={draft.email} onChange={event => setDraft({ ...draft, email: event.target.checked })} />{t('email')}</label>
        <label><input type="checkbox" checked={quiet} onChange={event =>
          setDraft({ ...draft, quiet_hours: event.target.checked ? hours : null })} />{t('quiet')}</label>
        {quiet && <>
          <div className="grid-pair">
            {(['start', 'end'] as const).map(field => <label key={field} className="field">{t(field)}
              <input type="time" className="control" required value={hours[field]} aria-invalid={invalid}
                onChange={event => setHours({ ...hours, [field]: event.target.value })} />
            </label>)}
          </div>
          <p className="small muted">{user.timezone} · {t('quietHint')}</p>
          {invalid && <p role="alert" className="field-error">{t('invalid')}</p>}
        </>}
      </div></FeatureGate>
      {stale ? <div role="alert" className="bordered">
        <p>{t('changed')}</p>
        <button type="button" className="button" disabled={initial.version === user.version} onClick={load}>{t('reload')}</button>
      </div> : save.isError && <Problem reason={save.error} />}
      <div className="dialog-actions">
        <Cancel onClick={close} disabled={save.isPending} />
        <Submit busy={save.isPending} disabled={!allowed}>{base('save')}</Submit>
      </div>
    </form>
  </Dialog>
}

export function PersonalPreferences() {
  const t = useText(copy)
  const [open, setOpen] = useState(false)
  return <div className="page-toolbar">
    <button className="button" type="button" onClick={() => setOpen(true)}>
      <SlidersHorizontal aria-hidden size={16} />{t('personal')}
    </button>
    {open && <PersonalDialog close={() => setOpen(false)} />}
  </div>
}

function TabsDialog({ project, close }: { project: ProjectDetail; close: () => void }) {
  const t = useText(copy)
  const projects = useText(projectText)
  const base = useText(common)
  const { notify } = useSite()
  const invalidate = useInvalidate()
  const [initial, setInitial] = useState(project)
  const [tabs, setTabs] = useState(() => projectOrder(project.settings.tabs))
  const [start, setStart] = useState(() => safeView(project.settings.start_view ?? project.start_view))
  const enabled = { backlog: !!project.backlog_enabled, reports: useFeature('REPORTS') }
  const visible = tabs.filter(tab => viewEnabled(tab, enabled))
  const unavailable = !viewEnabled(start, enabled)
  const before = projectOrder(initial.settings.tabs)
  const dirty = tabs.some((item, index) => item !== before[index]) || start !== safeView(initial.settings.start_view ?? initial.start_view)
  const save = useCommand(async () => {
    await invalidate('/projects', '/home', '/audit')
    close()
    notify(projects('projectSaved'))
  })
  const stale = project.version !== initial.version || errorKey(save.error) === 'stale'
  const allowed = dirty && !stale && !save.isPending
  async function reload() {
    if (initial.version === project.version) {
      await invalidate('/projects')
      return
    }
    setInitial(project)
    setTabs(projectOrder(project.settings.tabs))
    setStart(safeView(project.settings.start_view ?? project.start_view))
    save.reset()
  }
  return <Dialog title={t('configure')} onClose={close} busy={save.isPending}>
    <form className="dialog-form" onKeyDownCapture={requireConfirmation} onSubmit={event => {
      event.preventDefault()
      if (allowed) save.mutate({
        path: '/projects/' + project.id,
        options: { method: 'PATCH', version: initial.version, body: { navigation: { tabs, start_view: start } } },
      })
    }}>
      <Order<ProjectView> items={visible} label={projects} change={order => setTabs(reorderVisible(tabs, order, enabled))} title={t('tabs')} />
      <label className="field">{t('opening')}
        <select className="control" value={start} onChange={event => setStart(safeView(event.target.value))}>
          {unavailable && <option value={start} disabled>{projects(start)}</option>}
          {visible.map(tab => <option key={tab} value={tab}>{projects(tab)}</option>)}
        </select>
      </label>
      {unavailable && <p className="note">{t('inactive')} «{projects(safeView(project.start_view))}».</p>}
      <p className="small muted">{t('hint')}</p>
      {stale ? <div role="alert" className="bordered">
        <p>{t('changed')}</p>
        <button type="button" className="button" onClick={() => void reload()}>{t('reload')}</button>
      </div> : save.isError && <Problem reason={save.error} />}
      <div className="dialog-actions">
        <Cancel onClick={close} disabled={save.isPending} />
        <Submit busy={save.isPending} disabled={!allowed}>{base('save')}</Submit>
      </div>
    </form>
  </Dialog>
}

export function ProjectTabs({ project }: { project: ProjectDetail }) {
  const t = useText(copy)
  const projects = useText(projectText)
  const [open, setOpen] = useState(false)
  return <section className="project-section">
    <header>
      <h2>{t('tabs')}</h2>
      <button type="button" className="button compact" onClick={() => setOpen(true)}>
        <PanelsTopLeft aria-hidden size={16} />{t('configure')}
      </button>
    </header>
    <p className="small muted">{t('opening')} · {projects(safeView(project.start_view))}</p>
    {open && <TabsDialog project={project} close={() => setOpen(false)} />}
  </section>
}
