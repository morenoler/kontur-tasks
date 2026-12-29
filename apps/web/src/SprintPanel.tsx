import { ReportButton } from './ReportButton'
import { useState } from 'react'
import {
  CalendarDays, CalendarPlus, CheckCheck, ChevronRight, Columns3, Flag, ListTodo, Pencil, Play,
} from 'lucide-react'
import type { SprintSummary, SprintDetail } from '../../../packages/contracts/src/sprints.js'
import type { Board, BoardCard } from './read-models'
import { useLocale, useText } from './locale'
import { useInvalidate, usePages, useSite } from './work-context'
import { More, Problem } from './ui'
import { sprintText } from './sprint-text'
import { secondsText } from './issue-model'
import { IssueLink } from './issue-context'
import { SprintForm, FinishForm, PlacementForm, type SprintEditor } from './SprintForms'
import './styles/sprints.css'

function useMeasure() {
  const { locale } = useLocale()
  const t = useText(sprintText)
  return (s: SprintSummary, value = s.volume.estimate) =>
    s.estimate_unit === 'SECONDS'
      ? secondsText(value, locale)
      : value.toLocaleString(locale) + ' ' + t(s.estimate_unit)
}
function SprintSection({ sprint, select }: { sprint: SprintSummary; select: (id: string) => void }) {
  const [expanded, setExpanded] = useState(false)
  const t = useText(sprintText)
  const measure = useMeasure()
  const issues = usePages<SprintDetail['data'][number]>('/sprints/' + sprint.id, expanded)
  return (
    <details className="sprint-section" onToggle={(e) => setExpanded(e.currentTarget.open)}>
      <summary>
        <ChevronRight size={16} aria-hidden />
        <strong>{sprint.name}</strong>
        <span>
          {sprint.volume.count} · {measure(sprint)}
        </span>
      </summary>
      {expanded && (
        <div>
          {!!sprint.goal && <p className="muted small">{sprint.goal}</p>}
          {!sprint.volume.count && <p className="muted small">{t('noIssues')}</p>}
          {issues.isError && <Problem reason={issues.error} retry={() => void issues.refetch()} />}
          {issues.items.map((i) => (
            <IssueLink key={i.id} issueKey={i.key}>
              {i.key} · {i.summary}
            </IssueLink>
          ))}
          <More list={issues} />
          {sprint.state === 'CLOSED' && (
            <ReportButton
              kind="SPRINT"
              id={sprint.id}
              name={sprint.name}
              start={sprint.started_at}
              end={sprint.closed_at}
              unit={sprint.estimate_unit}
            />
          )}
          {sprint.state !== 'CLOSED' && (
            <button className="button" type="button" onClick={() => select(sprint.id)}>
              {t('view')}
            </button>
          )}
        </div>
      )}
    </details>
  )
}

export default function SprintPanel({
  board,
  value,
  select,
  issue,
  clear,
  canManage,
}: {
  board: Board
  value: string
  select: (next: string) => void
  issue: BoardCard | null
  clear: () => void
  canManage: boolean
}) {
  const { session, notify } = useSite()
  const { locale } = useLocale()
  const t = useText(sprintText)
  const measure = useMeasure()
  const invalidate = useInvalidate()
  const [editor, setEditor] = useState<SprintEditor | null>(null)
  const path = '/boards/' + board.id + '/sprints?limit=100&state='
  const active = usePages<SprintSummary>(path + 'ACTIVE')
  const future = usePages<SprintSummary>(path + 'PLANNED')
  const backlog = value === 'BACKLOG'
  const closed = usePages<SprintSummary>(path + 'CLOSED', backlog)
  const byName = (a: SprintSummary, b: SprintSummary) =>
    (a.starts_at ?? '~').localeCompare(b.starts_at ?? '~') || a.name.localeCompare(b.name)
  const planned = future.items.slice().sort(byName)
  const open = [...active.items, ...planned]
  const current =
    open.find((s) => s.id === value) ?? (!value && active.items.length === 1 ? active.items[0] : undefined)
  const date = (v: string) =>
    new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: session.user.timezone }).format(
      new Date(v),
    )
  function close() {
    setEditor(null)
    clear()
  }
  async function saved(next?: string) {
    if (next !== undefined) select(next)
    await invalidate('/boards/', '/sprints/', '/projects/', '/issues/', '/audit', '/home', '/search')
    notify(t('saved'))
    close()
  }
  const blocked = current?.state === 'PLANNED' && !board.parallel_sprints && active.items.length > 0
  return (
    <section className="sprint-panel" aria-label={t('placement')}>
      <div className="sprint-controls">
        <button
          type="button"
          className="button"
          aria-pressed={backlog}
          onClick={() => select(backlog ? '' : 'BACKLOG')}
        >
          {backlog ? <Columns3 size={16} aria-hidden /> : <ListTodo size={16} aria-hidden />}
          {backlog ? t('board') : t('backlog')}
        </button>
        <select
          className="control"
          aria-label={t('pick')}
          value={value}
          onChange={(e) => select(e.target.value)}
        >
          {backlog && <option value="BACKLOG">{t('choose')}</option>}
          <option value="">{t('all')}</option>
          {active.items.length > 0 && (
            <optgroup label={t('active')}>
              {active.items.map((s) => (
                <option value={s.id} key={s.id}>
                  {s.name}
                </option>
              ))}
            </optgroup>
          )}
          {planned.length > 0 && (
            <optgroup label={t('future')}>
              {planned.map((s) => (
                <option value={s.id} key={s.id}>
                  {s.name}
                </option>
              ))}
            </optgroup>
          )}
        </select>
        {canManage && (
          <button type="button" className="button sprint-plan" title={t('plan')} aria-label={t('plan')}
            onClick={() => setEditor({ action: 'plan' })}>
            <CalendarPlus size={16} aria-hidden />
            <span>{t('plan')}</span>
          </button>
        )}
      </div>
      {active.isError && <Problem reason={active.error} retry={() => void active.refetch()} />}
      {future.isError && <Problem reason={future.error} retry={() => void future.refetch()} />}
      <More list={active} />
      <More list={future} />
      {!value && active.isSuccess && !active.items.length && <p className="small muted">{t('noActive')}</p>}
      {current && (
        <div className="sprint-summary">
          <div className="sprint-head">
            <h3>{current.name}</h3>
            <span className="sprint-state" data-state={current.state}>{t(current.state)}</span>
            {current.starts_at && current.ends_at && (
              <span className="sprint-period small muted">
                <CalendarDays size={15} aria-hidden />
                {date(current.starts_at)} – {date(current.ends_at)}
              </span>
            )}
            {current.state === 'ACTIVE' && (
              <ReportButton
                kind="SPRINT"
                id={current.id}
                name={current.name}
                start={current.started_at}
                unit={current.estimate_unit}
              />
            )}
            {canManage && (
              <div className="sprint-buttons">
                <button
                  type="button"
                  className="icon-button"
                  aria-label={t('edit')}
                  title={t('edit')}
                  onClick={() => setEditor({ action: 'edit', sprint: current })}
                >
                  <Pencil size={16} />
                </button>
                {current.state === 'PLANNED' ? (
                  <button
                    type="button"
                    className="button primary"
                    disabled={blocked || !current.volume.count}
                    onClick={() => setEditor({ action: 'start', sprint: current })}
                  >
                    <Play size={15} />
                    {t('start')}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="button primary"
                    onClick={() => setEditor({ action: 'finish', sprint: current })}
                  >
                    <CheckCheck size={16} />
                    {t('finish')}
                  </button>
                )}
              </div>
            )}
          </div>
          {current.goal && <p className="sprint-goal">{current.goal}</p>}
          <div className="sprint-metrics">
            <strong>{measure(current)}</strong>
            <span>
              {t('count')} · {current.volume.count}
            </span>
            <span>
              {t('done')} · {current.volume.done}
              {current.volume.count > 0 && (
                <progress
                  className="sprint-progress"
                  aria-label={t('done')}
                  value={current.volume.done}
                  max={current.volume.count}
                />
              )}
            </span>
            <span>
              {t('unknown')} · {current.volume.unestimated}
            </span>
            <span>
              {t('time')} · {secondsText(current.volume.remaining_seconds, locale)}
            </span>
            <span className={current.volume.flagged ? 'sprint-flagged' : undefined}>
              <Flag size={13} aria-hidden /> {t('flagged')} · {current.volume.flagged}
            </span>
          </div>
          {current.state === 'PLANNED' && (blocked || !current.volume.count) && (
            <p className="small muted">{t(blocked ? 'parallel' : 'noWork')}</p>
          )}
        </div>
      )}
      {backlog && (!!planned.length || !!closed.items.length) && (
        <div className="sprint-sections">
          {planned.length > 0 && <h3>{t('future')}</h3>}
          {planned.map((s) => (
            <SprintSection key={s.id} sprint={s} select={select} />
          ))}
          {!!closed.items.length && (
            <details className="sprint-archive">
              <summary><ChevronRight size={16} aria-hidden /> {t('archive')}</summary>
              {closed.items.map((s) => (
                <SprintSection key={s.id} sprint={s} select={select} />
              ))}
              <More list={closed} />
            </details>
          )}
        </div>
      )}
      {backlog && closed.isError && <Problem reason={closed.error} retry={() => void closed.refetch()} />}
      {canManage && issue && <PlacementForm issue={issue} open={open} close={close} saved={saved} />}
      {canManage &&
        editor &&
        (editor.action === 'finish' ? (
          <FinishForm sprint={editor.sprint} planned={planned} close={close} saved={saved} />
        ) : (
          <SprintForm editor={editor} boardId={board.id} close={close} saved={saved} />
        ))}
    </section>
  )
}
