import { Pencil, Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import type { ServicePortal } from '../../../packages/contracts/src/service.js'
import type { ProjectDetail } from '../../../packages/contracts/src/types.js'
import type { SlaInput, SlaPolicy, SlaSettings } from '../../../packages/contracts/src/service-queues.js'
import { slaMetrics } from '../../../packages/contracts/src/service-queue-options.js'
import { useCatalogLabel } from './project-context'
import { useLocale, useText } from './locale'
import { useSite, useCommand, useInvalidate } from './work-context'
import { Problem } from './ui'
import { Loading } from './frame'
import { queueText, calendarErrors } from './queue-text'
import { formatBudget, policyIssue } from './queue-model'
import { removed, replaced, useServiceQuery } from './service-common'
import { SlaPolicyEditor } from './SlaPolicyEditor'
import { SlaCalendarEditor, standardWeek } from './SlaCalendarEditor'

type Props = { project: ProjectDetail; portals: ServicePortal[] }
function Editor({ project, portals, source }: { source: SlaSettings } & Props) {
  const { notify, tenant } = useSite()
  const t = useText(queueText)
  const errors = useText(calendarErrors)
  const { locale } = useLocale()
  const label = useCatalogLabel()
  const refresh = useInvalidate()
  const [draft, setDraft] = useState<SlaSettings>()
  const [edit, setEdit] = useState<{ type: 'calendar' | 'policy'; index: number }>()
  const value = draft ?? source
  const { calendars, policies } = value
  const change = (patch: Partial<SlaInput>) => {
    setDraft({ ...value, ...patch })
    setEdit(undefined)
  }
  const issue = policyIssue(policies, calendars)
  const route = '/service/sla'
  const save = useCommand(async () => {
    await refresh(route, '/service/queues')
    setDraft(undefined)
    notify(t('saved'))
  })
  function condition({ when }: SlaPolicy) {
    const priority = project.priorities.find((row) => row.id === when.priority_id)
    const service = portals
      .flatMap((portal) => portal.services)
      .find((row) => row.id === when.request_type_id)
    return (
      [
        when.priority_id && (priority ? label(priority) : t('missingOption')),
        when.channel && t(when.channel),
        when.request_type_id && (service?.name ?? t('missingOption')),
      ]
        .filter(Boolean)
        .join(' · ') || t('effective')
    )
  }
  function submit() {
    if (!draft || issue || save.isPending) return
    const body: SlaInput = { project_id: project.id, calendars, policies }
    save.mutate({ path: route, options: { method: 'PUT', version: value.version, body } })
  }
  return (
    <div className="svc-stack">
      <header className="svc-between">
        <h2>
          {t('policies')} · {value.version}
        </h2>
        <button
          type="button"
          className="button"
          disabled={save.isPending || policies.length >= 200}
          onClick={() => setEdit({ type: 'policy', index: -1 })}
        >
          <Plus size={16} aria-hidden />
          {t('newPolicy')}
        </button>
      </header>
      <p className="muted">{t('slaHint')}</p>
      <div className="svc-grid">
        {slaMetrics.map((metric) => (
          <section className="svc-panel svc-stack" key={metric}>
            <h3>{t(metric)}</h3>
            {policies
              .filter((p) => p.metric === metric)
              .sort((a, b) => a.priority - b.priority)
              .map((rule) => {
                const calendar = calendars.find((row) => row.code === rule.calendar)
                const index = policies.indexOf(rule)
                const title = condition(rule)
                return (
                  <article className="svc-between svc-row" key={rule.priority}>
                    <div>
                      <strong>
                        {rule.priority} · {title}
                      </strong>
                      <p className="small muted">
                        {formatBudget(rule.target_seconds, locale)} · {calendar?.name ?? rule.calendar}
                      </p>
                    </div>
                    <div className="svc-line">
                      <button
                        className="icon-button"
                        disabled={save.isPending}
                        type="button"
                        aria-label={t('editPolicy') + ' · ' + t(metric) + ' · ' + title}
                        title={t('editPolicy')}
                        onClick={() => setEdit({ type: 'policy', index })}
                      >
                        <Pencil size={16} aria-hidden />
                      </button>
                      <button
                        className="icon-button"
                        disabled={save.isPending || !Object.keys(rule.when).length}
                        type="button"
                        aria-label={t('removePolicy') + ' · ' + t(metric) + ' · ' + title}
                        title={t('removePolicy')}
                        onClick={() => change({ policies: removed(policies, index) })}
                      >
                        <Trash2 size={16} aria-hidden />
                      </button>
                    </div>
                  </article>
                )
              })}
          </section>
        ))}
      </div>
      <header className="svc-between">
        <h2>{t('calendars')}</h2>
        <button
          type="button"
          className="button"
          disabled={save.isPending || calendars.length >= 30}
          onClick={() => setEdit({ type: 'calendar', index: -1 })}
        >
          <Plus size={16} aria-hidden />
          {t('newCalendar')}
        </button>
      </header>
      <div className="svc-grid">
        {calendars.map((calendar, index) => (
          <article key={calendar.code} className="svc-panel svc-between">
            <div>
              <strong>{calendar.name}</strong>
              <p className="small muted">
                {calendar.code} · {calendar.time_zone}
              </p>
              <p className="small muted">
                {t('exceptions')} · {calendar.exceptions.length}
              </p>
            </div>
            <div className="svc-line">
              <button
                className="icon-button"
                disabled={save.isPending}
                type="button"
                aria-label={t('editCalendar') + ' · ' + calendar.name}
                title={t('editCalendar')}
                onClick={() => setEdit({ type: 'calendar', index })}
              >
                <Pencil size={16} aria-hidden />
              </button>
              <button
                className="icon-button"
                disabled={
                  save.isPending ||
                  calendars.length === 1 ||
                  policies.some((p) => p.calendar === calendar.code)
                }
                type="button"
                aria-label={t('removeCalendar') + ' · ' + calendar.name}
                title={t('removeCalendar')}
                onClick={() => change({ calendars: removed(calendars, index) })}
              >
                <Trash2 size={16} aria-hidden />
              </button>
            </div>
          </article>
        ))}
      </div>
      {issue && (
        <p role="alert" className="field-error">
          {errors(issue)}
        </p>
      )}
      {save.isError && <Problem reason={save.error} />}
      <footer className="svc-line">
        <button
          type="button"
          className="button primary"
          disabled={!draft || !!issue || save.isPending}
          onClick={submit}
        >
          {t('save')}
        </button>
        {draft && (
          <>
            <button
              type="button"
              className="button"
              disabled={save.isPending}
              onClick={() => {
                setDraft(undefined)
                save.reset()
                void refresh(route)
              }}
            >
              {t('discard')}
            </button>
            <span className="small muted" role="status">
              {t('unsaved')}
            </span>
          </>
        )}
      </footer>
      {edit?.type === 'policy' && (
        <SlaPolicyEditor
          project={project}
          portals={portals}
          policies={policies}
          calendars={calendars}
          index={edit.index}
          close={() => setEdit(undefined)}
          apply={(next) => change({ policies: next })}
        />
      )}
      {edit?.type === 'calendar' && (
        <SlaCalendarEditor
          initial={
            calendars[edit.index] ?? {
              code: '',
              name: '',
              time_zone: tenant.timezone,
              week: standardWeek(),
              exceptions: [],
            }
          }
          existing={removed(calendars, edit.index).map((row) => row.code)}
          close={() => setEdit(undefined)}
          apply={(next) =>
            change({
              calendars: edit.index === -1 ? [...calendars, next] : replaced(calendars, edit.index, next),
            })
          }
        />
      )}
    </div>
  )
}
export default function SlaSettingsPage(props: Props) {
  const query = useServiceQuery<SlaSettings>('/service/sla?project_id=' + props.project.id)
  if (query.isError) return <Problem reason={query.error} retry={() => void query.refetch()} />
  if (query.isPending) return <Loading />
  return <Editor {...props} source={query.data} />
}
