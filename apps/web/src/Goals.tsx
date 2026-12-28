import { Temporal } from '@js-temporal/polyfill'
import { Bell, KanbanSquare, Link2, Pencil, Plus, Target, Users } from 'lucide-react'
import { useState } from 'react'
import { PortfolioGate } from './features'
import { portfolioText } from './portfolio-text'
import { Link, NavLink, useParams } from 'react-router-dom'
import type { BoardView } from '../../../packages/contracts/src/boards.js'
import type { Goal, Team } from '../../../packages/contracts/src/goals.js'
import { Loading } from './frame'
import { GoalEditor } from './GoalEditor'
import { TeamSelect } from './GoalFields'
import { GoalLinks, LinkedItems } from './GoalLinks'
import { GoalInbox, GoalUpdates, Subscribe } from './GoalUpdates'
import { TeamEditor } from './TeamEditor'
import { useGoalRecord, useGoalTeams, useGoalMembers } from './goal-data'
import { rawPercent } from './goal-model'
import { goalText } from './goal-text'
import { useText, useLocale, useTitle } from './locale'
import { canReadTeam } from './organization'
import { useOrganizationPermissions, useProject } from './project-context'
import { projectRoute } from './projects'
import { Avatar, Blank, More, Problem } from './ui'
import { usePages, useSite } from './work-context'
import './styles/goals.css'

const views = {
  goals: { path: '/goals', Icon: Target },
  teams: { path: '/teams', Icon: Users },
  inbox: { path: '/goal-updates', Icon: Bell },
}
type View = keyof typeof views
export default function Goals({ view }: { view: View }) {
  const { id } = useParams()
  const { path, tenant } = useSite()
  const t = useText(goalText)
  useTitle(t(view))
  if (!canReadTeam(tenant.role)) return <Problem reason={{ status: 403 }} />
  return (
    <section className="page goal-page">
      <nav className="goal-tabs" aria-label={t('nav')}>
        {(Object.keys(views) as View[]).map((name) => {
          const { path: route, Icon } = views[name]
          return (
            <NavLink key={name} to={path(route)}>
              <Icon aria-hidden size={16} />
              {t(name)}
            </NavLink>
          )
        })}
      </nav>
      {view === 'inbox' ? (
        <GoalInbox />
      ) : view === 'teams' ? (
        id ? (
          <TeamPage key={id} id={id} />
        ) : (
          <TeamList />
        )
      ) : id ? (
        <GoalPage key={id} id={id} />
      ) : (
        <GoalList />
      )}
    </section>
  )
}

function GoalSummary({ goal }: { goal: Goal }) {
  const t = useText(goalText)
  const { locale } = useLocale()
  const period = (date: string) =>
    Temporal.PlainDate.from(date).toLocaleString(locale, { dateStyle: 'medium' })
  const amount = (n: number | null) => n?.toLocaleString(locale, { maximumSignificantDigits: 15 }) ?? '—'
  return (
    <>
      <div className="goal-line">
        <span className={'goal-state ' + goal.state}>{t(goal.state)}</span>
        <span className="small muted">
          <time dateTime={goal.start_date}>{period(goal.start_date)}</time> –{' '}
          <time dateTime={goal.end_date}>{period(goal.end_date)}</time>
        </span>
      </div>
      {goal.unit ? (
        <div className="goal-progress">
          <div className="goal-line">
            <span>
              {amount(goal.current)} / {amount(goal.target)} {goal.unit}
            </span>
            <b>{rawPercent(goal.progress, locale)}</b>
          </div>
          {goal.display_percent === null ? (
            <small className="muted">{t('noProgress')}</small>
          ) : (
            <progress max={100} value={goal.display_percent} aria-label={t('progress')} />
          )}
          <small className="muted">
            {t('baseline')} · {amount(goal.baseline)} {goal.unit}
          </small>
        </div>
      ) : (
        <p className="muted small">{t('noScale')}</p>
      )}
      {!!goal.labels.length && (
        <div className="goal-marks">
          {goal.labels.map((label) => (
            <span key={label}>{label}</span>
          ))}
        </div>
      )}
    </>
  )
}
function GoalList({ team }: { team?: Team }) {
  const {
    path,
    session: { user },
  } = useSite()
  const t = useText(goalText)
  const [open, edit] = useState(false)
  const [filter, select] = useState<string | null>(null)
  const teams = useGoalTeams()
  const current = team ?? teams.items.find((item) => item.id === filter)
  const manage = useOrganizationPermissions()
  const mayCreate =
    !current || current.member_ids.includes(user.id) || manage.data?.permissions.includes('goal.manage')
  const goals = usePages<Goal>('/goals' + (current ? '?team_id=' + current.id : ''))
  const members = useGoalMembers()
  return (
    <>
      <div className="goal-line">
        {team ? <h2>{t('teamGoals')}</h2> : <h1>{t('goals')}</h1>}
        {mayCreate && (
          <button className="button primary" onClick={() => edit(true)}>
            <Plus size={16} aria-hidden />
            {t('createGoal')}
          </button>
        )}
      </div>
      {!team && (
        <div className="goal-filter">
          <TeamSelect value={filter} set={select} items={teams.isError ? [] : teams.items} filter />
          <More list={teams} />
          {teams.isError && <Problem reason={teams.error} retry={() => void teams.refetch()} />}
        </div>
      )}
      {goals.isPending ? (
        <Loading />
      ) : goals.isError ? (
        <Problem reason={goals.error} retry={() => void goals.refetch()} />
      ) : goals.items.length ? (
        <div className="goal-grid">
          {goals.items.map((goal) => (
            <article key={goal.id} className="goal-panel goal-mini">
              <h3>
                <Link to={path('/goals/' + goal.id)}>{goal.name}</Link>
              </h3>
              <GoalSummary goal={goal} />
              <div className="goal-byline">
                <Avatar name={members.name(goal.owner_id) ?? '?'} id={goal.owner_id} />
                <span>{members.name(goal.owner_id) ?? t('missingUser')}</span>
              </div>
            </article>
          ))}
        </div>
      ) : (
        <Blank title={t('noGoals')} icon={Target} hint={t('goalHint')} />
      )}
      <More list={goals} />
      {!team && <More list={members} />}
      {open && mayCreate && <GoalEditor team={current} close={() => edit(false)} />}
    </>
  )
}
function GoalPage({ id }: { id: string }) {
  const t = useText(goalText)
  const { path } = useSite()
  const portfolio = useText(portfolioText)
  const query = useGoalRecord<Goal>('/goals/' + encodeURIComponent(id))
  const team = useGoalRecord<Team>('/teams/' + query.data?.team_id, !!query.data?.team_id)
  const members = useGoalMembers()
  const [open, edit] = useState<{ goal: Goal; mode: 'edit' | 'links' } | null>(null)
  const close = () => edit(null)
  if (query.isError) return <Problem reason={query.error} retry={() => void query.refetch()} />
  const goal = query.data
  if (!goal) return <Loading />
  const owner = members.name(goal.owner_id)
  return (
    <>
      <header className="goal-line">
        <h1>{goal.name}</h1>
        <div className="goal-actions">
          <PortfolioGate>
            <Link className="button compact" to={path('/portfolio?goal=' + goal.id)}>
              {portfolio('nav')}
            </Link>
          </PortfolioGate>
          <Subscribe goal={goal} />
          {goal.can_edit && (
            <button className="button" onClick={() => edit({ goal, mode: 'edit' })}>
              <Pencil size={15} aria-hidden />
              {t('editGoal')}
            </button>
          )}
        </div>
      </header>
      <div className="goal-detail">
        <article className="goal-panel goal-mini">
          <GoalSummary goal={goal} />
          {goal.description && <p className="goal-copy">{goal.description}</p>}
          <div className="goal-line">
            <div className="goal-byline">
              <Avatar name={owner ?? '?'} id={goal.owner_id} />
              <div>
                <small className="muted">{t('owner')}</small>
                {owner ?? t('missingUser')}
              </div>
            </div>
            {!team.isError && team.data && <Link to={path('/teams/' + team.data.id)}>{team.data.name}</Link>}
          </div>
          <More list={members} />
        </article>
        <section className="goal-panel">
          <div className="goal-line">
            <h2>{t('links')}</h2>
            {goal.can_edit && (
              <button className="button compact" onClick={() => edit({ goal, mode: 'links' })}>
                <Link2 size={16} aria-hidden />
                {t('editLinks')}
              </button>
            )}
          </div>
          {goal.links.length ? (
            <LinkedItems links={goal.links} />
          ) : (
            <p className="small muted">{t('noLinks')}</p>
          )}
        </section>
      </div>
      <GoalUpdates goal={goal} />
      {open &&
        goal.can_edit &&
        (open.mode === 'edit' ? (
          <GoalEditor goal={open.goal} close={close} />
        ) : (
          <GoalLinks goal={open.goal} close={close} />
        ))}
    </>
  )
}
function TeamList() {
  const t = useText(goalText)
  const { path } = useSite()
  const teams = useGoalTeams()
  const members = useGoalMembers()
  const [open, edit] = useState(false)
  return (
    <>
      <header className="goal-line">
        <h1>{t('teams')}</h1>
        <button className="button primary" onClick={() => edit(true)}>
          <Plus size={16} aria-hidden />
          {t('createTeam')}
        </button>
      </header>
      <p className="muted">{t('teamHint')}</p>
      {teams.isPending ? (
        <Loading />
      ) : teams.isError ? (
        <Problem reason={teams.error} retry={() => void teams.refetch()} />
      ) : teams.items.length ? (
        <div className="goal-grid">
          {teams.items.map((team) => (
            <article key={team.id} className="goal-panel goal-mini">
              <h3>
                <Link to={path('/teams/' + team.id)}>{team.name}</Link>
              </h3>
              {team.description && <p className="goal-clamp">{team.description}</p>}
              <div className="goal-line">
                <div className="goal-byline">
                  <Avatar name={members.name(team.owner_id) ?? '?'} id={team.owner_id} />
                  {members.name(team.owner_id) ?? t('missingUser')}
                </div>
                <span className="muted small">
                  {t('members')} · {team.member_ids.length}
                </span>
              </div>
            </article>
          ))}
        </div>
      ) : (
        <Blank title={t('noTeams')} icon={Users} />
      )}
      <More list={teams} />
      <More list={members} />
      {open && <TeamEditor close={() => edit(false)} />}
    </>
  )
}
function BoardLink({ id }: { id: string }) {
  const t = useText(goalText)
  const { path } = useSite()
  const board = useGoalRecord<BoardView>('/boards/' + id)
  const project = useProject(board.data?.home_project_id)
  return board.isSuccess && project.isSuccess ? (
    <Link className="button" to={path(projectRoute({ ...project.data, board_id: id }, 'board'))}>
      <KanbanSquare size={16} aria-hidden />
      {t('openBoard')} · {board.data.name}
    </Link>
  ) : null
}
function TeamPage({ id }: { id: string }) {
  const t = useText(goalText)
  const query = useGoalRecord<Team>('/teams/' + encodeURIComponent(id))
  const members = useGoalMembers()
  const [open, edit] = useState<Team | null>(null)
  if (query.isError) return <Problem reason={query.error} retry={() => void query.refetch()} />
  const team = query.data
  if (!team) return <Loading />
  return (
    <>
      <header className="goal-line">
        <h1>{team.name}</h1>
        <div className="goal-actions">
          {team.board_id && <BoardLink id={team.board_id} />}
          {team.can_edit && (
            <button className="button" onClick={() => edit(team)}>
              <Pencil size={15} aria-hidden />
              {t('editTeam')}
            </button>
          )}
        </div>
      </header>
      {team.description && <p className="goal-copy">{team.description}</p>}
      <section className="goal-panel">
        <h2>
          {t('members')} · {team.member_ids.length}
        </h2>
        <div className="goal-roster">
          {members.active
            .filter((m) => team.member_ids.includes(m.user_id))
            .map((m) => (
              <div key={m.user_id} className="goal-byline">
                <Avatar name={m.name} id={m.user_id} />
                <div>
                  {m.name}
                  {team.owner_id === m.user_id && <small className="muted">{t('owner')}</small>}
                </div>
              </div>
            ))}
        </div>
        {members.isError && <Problem reason={members.error} retry={() => void members.refetch()} />}
        <More list={members} />
      </section>
      <GoalList team={team} />
      {open && team.can_edit && <TeamEditor team={open} close={() => edit(null)} />}
    </>
  )
}
