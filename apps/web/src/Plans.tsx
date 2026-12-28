import { DateSpan } from './DayStamp'
import { CalendarRange, Copy, ListChecks, Plus, RefreshCw, WandSparkles } from 'lucide-react'
import { useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import type { Plan, PlanOptions, Scenario } from '../../../packages/contracts/src/plans.js'
import { useText, useLocale, useTitle } from './locale'
import { failure } from './identity'
import { canReadTeam } from './organization'
import { formatDate } from './projects'
import { PlanProvider, usePlan, usePlanQuery, sources } from './plan-data'
import { planText } from './plan-text'
import { CreatePlan, CreateScenario } from './PlanForms'
import { ApplyForm, ScheduleForm } from './PlanCommands'
import { PlanTimeline } from './PlanTimeline'
import { PlanProgram } from './PlanProgram'
import { PlanPeople } from './PlanPeople'
import { PlanCompare } from './PlanCompare'
import { PlanWarnings } from './PlanShared'
import { Blank, More, Problem } from './ui'
import { Loading } from './frame'
import { usePages, useSite, useInvalidate } from './work-context'
import './styles/plans.css'

const tabs = ['timeline', 'program', 'people', 'compare'] as const
// Keep dialogs mounted across transient background errors only. A denied
// or missing resource must stop displaying any data from the cache.
function unavailable(query: { isError: boolean; error: unknown; data: unknown }) {
  if (!query.isError) return false
  const status = failure(query.error).status
  return !query.data || (!!status && status < 500 && status !== 429)
}
type Tab = (typeof tabs)[number]
function PlanList({ options }: { options: PlanOptions }) {
  const t = useText(planText)
  const { path } = useSite()
  const plans = usePages<Plan>('/plans')
  const [open, create] = useState(false)
  const allowed = options.projects.some((p) => p.can_manage)
  return (
    <>
      <header className="plan-line">
        <h1>{t('nav')}</h1>
        {allowed && (
          <button className="button primary" type="button" onClick={() => create(true)}>
            <Plus size={16} aria-hidden />
            {t('create')}
          </button>
        )}
      </header>
      <p className="muted">{t('hint')}</p>
      {!allowed && <p className="note">{t('cannotCreate')}</p>}
      {plans.isPending ? (
        <Loading />
      ) : plans.isError ? (
        <Problem reason={plans.error} retry={() => void plans.refetch()} />
      ) : plans.items.length ? (
        <div className="plan-cards">
          {plans.items.map((item) => (
            <article key={item.id} className="plan-card">
              <h2>
                <Link to={path('/plans/' + item.id)}>{item.name}</Link>
              </h2>
              <span>
                <DateSpan start={item.start_date} end={item.end_date} />
              </span>
              <span className="muted small">{item.timezone}</span>
              <span className="muted small">
                {t('sources')} · {item.sources.length} / {t('scenario')} · {item.scenarios.length}
              </span>
            </article>
          ))}
        </div>
      ) : (
        <Blank title={t('empty')} icon={CalendarRange} />
      )}
      <More list={plans} />
      {allowed && open && <CreatePlan options={options} close={() => create(false)} />}
    </>
  )
}
function ScenarioBody({
  tab,
  compare,
  select,
  refresh,
}: {
  tab: Tab
  compare: string
  select: (id: string, tab: Tab, compare?: string) => void
  refresh: () => void
}) {
  const { scenario, plan, canManage } = usePlan()
  const { locale } = useLocale()
  const t = useText(planText)
  const [open, edit] = useState<'scenario' | 'schedule' | 'apply' | null>(null)
  const close = () => edit(null)
  const stale = scenario.issues.some((item) => item.stale)
  return (
    <>
      <div className="plan-line plan-commandbar">
        <label className="field">
          {t('scenario')}
          <select className="control" value={scenario.id} onChange={(e) => select(e.target.value, tab)}>
            {plan.scenarios.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        <div className="plan-actions">
          <button
            className="icon-button"
            title={t('refresh')}
            aria-label={t('refresh')}
            type="button"
            onClick={refresh}
          >
            <RefreshCw size={16} aria-hidden />
          </button>
          {canManage && (
            <>
              <button className="button" type="button" onClick={() => edit('scenario')}>
                <Copy size={16} aria-hidden />
                {t('newScenario')}
              </button>
              <button className="button" type="button" onClick={() => edit('schedule')}>
                <WandSparkles size={16} aria-hidden />
                {t('schedule')}
              </button>
              <button className="button primary" type="button" onClick={() => edit('apply')}>
                <ListChecks size={16} aria-hidden />
                {t('apply')}
              </button>
            </>
          )}
        </div>
      </div>
      <div>
        <p className="muted small">
          {t('snapshot')} · {formatDate(scenario.snapshot_at, locale, plan.timezone, true)} · {t('revision')}{' '}
          {scenario.version}
        </p>
        {canManage && <p className="muted small">{t('draft')}</p>}
      </div>
      <div className="plan-tabs">
        {tabs.map((name) => (
          <button
            type="button"
            key={name}
            aria-pressed={name === tab}
            onClick={() => select(scenario.id, name, name === 'compare' ? compare : '')}
          >
            {t(name)}
          </button>
        ))}
      </div>
      {scenario.incomplete && <p className="note warning">{t('incomplete')}</p>}
      {stale && (
        <div className="note warning">
          <b>{t('STALE')}</b> · {t('staleHint')}
        </div>
      )}
      {!!scenario.warnings.length && (
        <details className="plan-section">
          <summary>
            {t('risks')} · {scenario.warnings.length}
          </summary>
          <PlanWarnings items={scenario.warnings} />
        </details>
      )}
      {!!scenario.skipped.length && (
        <details className="plan-section">
          <summary>
            {t('skipped')} · {scenario.skipped.length}
          </summary>
          <PlanWarnings items={scenario.skipped} />
        </details>
      )}
      {tab === 'timeline' ? (
        <PlanTimeline />
      ) : tab === 'program' ? (
        <PlanProgram />
      ) : tab === 'people' ? (
        <PlanPeople />
      ) : (
        <PlanCompare key={compare} compare={compare} select={(id) => select(scenario.id, 'compare', id)} />
      )}
      {open &&
        canManage &&
        (open === 'scenario' ? (
          <CreateScenario close={close} select={(id) => select(id, tab)} />
        ) : open === 'schedule' ? (
          <ScheduleForm close={close} />
        ) : (
          <ApplyForm close={close} />
        ))}
    </>
  )
}
function PlanDetail({ id, options }: { id: string; options: PlanOptions }) {
  const { path } = useSite()
  const t = useText(planText)
  const [params, change] = useSearchParams()
  const plan = usePlanQuery<Plan>('/plans/' + encodeURIComponent(id))
  const ids = params.getAll('scenario')
  const active =
    ids.length === 0
      ? plan.data?.scenarios[0]
      : ids.length === 1
        ? plan.data?.scenarios.find((item) => item.id === ids[0]!.toLowerCase())
        : undefined
  const comparisons = params.getAll('compare_to')
  const tab = tabs.find((name) => name === params.get('tab')) ?? (comparisons.length ? 'compare' : 'timeline')
  const requested = comparisons[0]?.toLowerCase() ?? ''
  const compare =
    tab === 'compare' &&
    comparisons.length === 1 &&
    requested !== active?.id &&
    /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(requested)
      ? requested
      : ''
  const invalid = tab === 'compare' && comparisons.length > 0 && !compare
  const resource = '/scenarios/' + active?.id + (compare ? '?compare_to=' + compare : '')
  const query = usePlanQuery<Scenario>(resource, !!active && !invalid)
  const invalidate = useInvalidate()
  const refresh = () => void invalidate('/plans', '/scenarios')
  function select(scenario: string, next: Tab, other?: string) {
    change({ scenario, tab: next, ...(other ? { compare_to: other } : {}) })
  }
  if (unavailable(plan)) return <Problem reason={plan.error} retry={refresh} />
  if (!plan.data) return <Loading />
  const item = plan.data
  return (
    <>
      <header>
        <Link to={path('/plans')}>{t('nav')}</Link>
        <h1>{item.name}</h1>
        <div className="plan-actions">
          <span className="muted small">
            <DateSpan start={item.start_date} end={item.end_date} /> · {item.timezone}
          </span>
          <details>
            <summary>
              {t('sources')} · {item.sources.length}
            </summary>
            <ul>
              {item.sources.map((s) => (
                <li key={s.source_type + s.source_id}>
                  {t(s.source_type)} ·{' '}
                  {sources(options, s.source_type).find((m) => m.id === s.source_id)?.name ?? '—'}
                </li>
              ))}
            </ul>
          </details>
        </div>
      </header>
      {plan.isError && <Problem reason={plan.error} retry={refresh} />}
      {active && !invalid && query.isError && !unavailable(query) && (
        <Problem reason={query.error} retry={refresh} />
      )}
      {!active ? (
        <>
          <p role="alert">{t('missingScenario')}</p>
          <div className="plan-line plan-commandbar">
            <label className="field">
              {t('scenario')}
              <select className="control" value="" onChange={(e) => select(e.target.value, 'timeline')}>
                <option value="" disabled>
                  {t('choose')}
                </option>
                {item.scenarios.map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.name}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" className="button" onClick={refresh}>
              {t('refresh')}
            </button>
          </div>
        </>
      ) : invalid || unavailable(query) ? (
        <>
          {invalid ? (
            <p role="alert">{t('invalidComparison')}</p>
          ) : (
            <Problem reason={query.error} retry={refresh} />
          )}
          {(invalid || compare) && (
            <button type="button" className="button" onClick={() => select(active.id, 'compare')}>
              {t('resetCompare')}
            </button>
          )}
        </>
      ) : !query.data ? (
        <Loading />
      ) : (
        <PlanProvider key={query.data.id} plan={item} scenario={query.data} options={options}>
          <ScenarioBody tab={tab} compare={compare} select={select} refresh={refresh} />
        </PlanProvider>
      )}
    </>
  )
}
export default function Plans() {
  const { id } = useParams()
  const { tenant } = useSite()
  const allowed = canReadTeam(tenant.role)
  const options = usePlanQuery<PlanOptions>('/plans/options', allowed)
  const t = useText(planText)
  useTitle(t('nav'))
  if (!allowed) return <Problem reason={{ status: 403 }} />
  if (unavailable(options)) return <Problem reason={options.error} retry={() => void options.refetch()} />
  if (!options.data) return <Loading />
  return (
    <section className="page plan-page">
      {options.isError && <Problem reason={options.error} retry={() => void options.refetch()} />}
      {id ? <PlanDetail key={id} id={id} options={options.data} /> : <PlanList options={options.data} />}
    </section>
  )
}
