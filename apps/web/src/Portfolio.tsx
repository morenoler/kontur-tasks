import { DateSpan } from './DayStamp'
import { BriefcaseBusiness, CalendarRange, Pencil, Plus, RefreshCw, Target } from 'lucide-react'
import { useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import type { Goal } from '../../../packages/contracts/src/goals.js'
import type { Program, Increment, IncrementCard } from '../../../packages/contracts/src/portfolio-model.js'
import { Loading } from './frame'
import { useText, useTitle } from './locale'
import { canReadTeam } from './organization'
import { portfolioText } from './portfolio-text'
import { ProgramForm, periods, programs, programPath, periodPath, portfolioInterval } from './PortfolioFields'
import PortfolioPeriod from './PortfolioPeriod'
import PortfolioScope from './PortfolioScope'
import PortfolioHistory from './PortfolioHistory'
import PortfolioImport from './PortfolioImport'
import { useServiceQuery } from './service-common'
import { Blank, More, Problem } from './ui'
import { useInvalidate, usePages, useSite } from './work-context'
import './styles/service.css'
import './styles/portfolio.css'

function GoalLink({ program }: { program: Program }) {
  const { path } = useSite()
  const t = useText(portfolioText)
  return (
    <div className="svc-actions small">
      <Target aria-hidden size={15} />
      {t('goal')} · <Link to={path('/goals/' + program.goal.id)}>{program.goal.name}</Link>
    </div>
  )
}

function Programs({ filter }: { filter: string }) {
  const t = useText(portfolioText)
  const { path } = useSite()
  const [open, show] = useState(false)
  const goal = useServiceQuery<Goal>('/goals/' + encodeURIComponent(filter), !!filter, portfolioInterval())
  const list = usePages<Program>(
    programs + (filter ? '?goal_id=' + encodeURIComponent(filter) : ''),
    true,
    portfolioInterval,
  )
  const goals = usePages<Goal>('/goals?limit=100', !filter)
  const allowed = filter
    ? goal.isSuccess && goal.data.can_edit
    : goals.isSuccess && goals.items.some((g) => g.can_edit)
  if (filter && goal.isError) return <Problem reason={goal.error} retry={() => void goal.refetch()} />
  return (
    <>
      <header className="svc-between">
        <h1>{t('nav')}</h1>
        {allowed && (
          <button type="button" className="button primary" onClick={() => show(true)}>
            <Plus aria-hidden size={16} />
            {t('create')}
          </button>
        )}
      </header>
      <p className="muted">{t('subtitle')}</p>
      <div className="svc-actions">
        {filter && (
          <Link className="button compact" to={path('/portfolio')}>
            {t('programs')}
          </Link>
        )}
        <Link className="button compact" to={path('/goals')}>
          {t('goals')}
        </Link>
        <Link className="button compact" to={path('/plans')}>
          {t('plans')}
        </Link>
        <PortfolioImport />
        {goal.isSuccess && <Link to={path('/goals/' + goal.data.id)}>{goal.data.name}</Link>}
      </div>
      {!filter && !allowed && (
        <>
          {goals.isError && <Problem reason={goals.error} retry={() => void goals.refetch()} />}
          {goals.isSuccess && !goals.hasNextPage && <p className="note">{t('noGoals')}</p>}
          <More list={goals} />
        </>
      )}
      {list.isPending ? (
        <Loading />
      ) : list.isError ? (
        <Problem reason={list.error} retry={() => void list.refetch()} />
      ) : list.items.length ? (
        <div className="svc-grid">
          {list.items.map((item) => (
            <article className="svc-panel svc-stack" key={item.id}>
              <h2>
                <Link to={path(programPath(item.id))}>{item.name}</Link>
              </h2>
              <GoalLink program={item} />
              <p className="small muted">
                {t('manager')} · {item.manager.name}
              </p>
            </article>
          ))}
        </div>
      ) : (
        <Blank icon={BriefcaseBusiness} title={t('noPrograms')} />
      )}
      <More list={list} />
      {open && allowed && <ProgramForm goal={goal.data} close={() => show(false)} />}
    </>
  )
}

function Periods({ program }: { program: Program }) {
  const { path } = useSite()
  const t = useText(portfolioText)
  const [open, show] = useState(false)
  const list = usePages<IncrementCard>(periods + '?program_id=' + program.id, true, portfolioInterval)
  return (
    <>
      <div className="svc-between">
        <h2>{t('periods')}</h2>
        {program.can_manage && (
          <button className="button primary" type="button" onClick={() => show(true)}>
            <Plus size={16} aria-hidden />
            {t('addPeriod')}
          </button>
        )}
      </div>
      {list.isPending ? (
        <Loading />
      ) : list.isError ? (
        <Problem reason={list.error} retry={() => void list.refetch()} />
      ) : list.items.length ? (
        <div className="svc-grid">
          {list.items.map((row) => (
            <article key={row.id} className="svc-panel svc-stack">
              <h3>
                <Link to={path(periodPath(program.id, row.id))}>{row.name}</Link>
              </h3>
              <span className="pf-dates">
                <DateSpan start={row.start_date} end={row.end_date} />
              </span>
              <p className="small muted">
                {row.scenario_name} · {t('baseline')} {row.baseline_no}
              </p>
            </article>
          ))}
        </div>
      ) : (
        <Blank title={t('noPeriods')} icon={CalendarRange} />
      )}
      <More list={list} />
      {open && program.can_manage && <PortfolioPeriod program={program.id} close={() => show(false)} />}
    </>
  )
}

function Period({ program, id }: { program: string; id: string }) {
  const t = useText(portfolioText)
  const { path } = useSite()
  const [edit, show] = useState<Increment | null>(null)
  const query = useServiceQuery<Increment>(periods + '/' + encodeURIComponent(id), true, portfolioInterval())
  if (query.isError) return <Problem reason={query.error} retry={() => void query.refetch()} />
  const item = query.data
  if (!item) return <Loading />
  if (item.program_id !== program) return <Problem reason={{ status: 404 }} />
  return (
    <>
      <section className="svc-panel svc-stack pf-current">
        <header className="svc-between">
          <h2>{item.name}</h2>
          {item.can_manage && (
            <button type="button" className="button compact" onClick={() => show(item)}>
              <Pencil aria-hidden size={14} />
              {t('editPeriod')}
            </button>
          )}
        </header>
        <div className="svc-between">
          <span className="pf-dates">
            <DateSpan start={item.start_date} end={item.end_date} />
          </span>
          <span className="small">
            {t('baseline')} {item.baseline_no} · {t('revision')} {item.scenario_version}
          </span>
        </div>
        <div className="svc-actions">
          {item.scenario_name}
          <Link className="small" to={path('/plans/' + item.plan_id + '?scenario=' + item.scenario_id)}>
            {t('planLink')}
          </Link>
        </div>
      </section>
      <PortfolioScope item={item} />
      <PortfolioHistory id={item.id} />
      {item.can_manage && edit && <PortfolioPeriod program={program} item={edit} close={() => show(null)} />}
    </>
  )
}

function ProgramDetail({ id, period }: { id: string; period: string }) {
  const t = useText(portfolioText)
  const { path } = useSite()
  const refresh = useInvalidate()
  const [edit, show] = useState<Program | null>(null)
  const query = useServiceQuery<Program>(programs + '/' + encodeURIComponent(id), true, portfolioInterval())
  if (query.isError) return <Problem reason={query.error} retry={() => void query.refetch()} />
  const item = query.data
  if (!item) return <Loading />
  return (
    <>
      <div className="svc-between">
        <div className="svc-actions">
          <Link to={path('/portfolio')}>{t('nav')}</Link>
          {period && <Link to={path(programPath(id))}>{t('periods')}</Link>}
        </div>
        <button
          type="button"
          className="icon-button"
          title={t('refresh')}
          aria-label={t('refresh')}
          onClick={() => void refresh('/portfolio/', '/scenarios/', '/plans')}
        >
          <RefreshCw size={15} aria-hidden />
        </button>
      </div>
      <header className="svc-between">
        <h1>{item.name}</h1>
        {item.can_edit && (
          <button className="button compact" type="button" onClick={() => show(item)}>
            <Pencil size={14} aria-hidden />
            {t('edit')}
          </button>
        )}
      </header>
      <div className="svc-between">
        <GoalLink program={item} />
        <p className="small muted">
          {t('manager')} · {item.manager.name}
        </p>
      </div>
      {period ? <Period key={period} program={item.id} id={period} /> : <Periods program={item} />}
      {item.can_edit && edit && <ProgramForm item={edit} close={() => show(null)} />}
    </>
  )
}

export default function Portfolio() {
  const { id } = useParams()
  const [params] = useSearchParams()
  const { tenant } = useSite()
  const t = useText(portfolioText)
  useTitle(t('nav'))
  if (!canReadTeam(tenant.role)) return <Problem reason={{ status: 403 }} />
  const filter = params.get('goal') ?? ''
  return (
    <section className="page svc-base svc-stack pf-page">
      {id ? (
        <ProgramDetail id={id} key={id} period={params.get('increment') ?? ''} />
      ) : (
        <Programs key={filter} filter={filter} />
      )}
    </section>
  )
}
