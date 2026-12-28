import { Temporal } from '@js-temporal/polyfill'
import { Plus, X } from 'lucide-react'
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type {
  Plan,
  PlanSource,
  PlanOptions,
  Scenario,
  Initiative,
} from '../../../packages/contracts/src/plans.js'
import { planSources } from '../../../packages/contracts/src/plan-options.js'
import { useText, common } from './locale'
import { knownTimezone } from './organization'
import { sources, usePlan, usePlanRefresh } from './plan-data'
import { planText } from './plan-text'
import { PlanForm, PlanPeriod } from './PlanShared'
import { useSite, useCommand } from './work-context'

export function CreatePlan({ options, close }: { options: PlanOptions; close: () => void }) {
  const t = useText(planText)
  const c = useText(common)
  const {
    session: { user },
    path,
  } = useSite()
  const navigate = useNavigate()
  const refresh = usePlanRefresh()
  const [name, rename] = useState('')
  const [zone, change] = useState(user.timezone)
  const [range, choose] = useState(() => {
    const today = Temporal.Now.plainDateISO(user.timezone)
    return { start_date: today.toString(), end_date: today.add({ months: 3 }).toString() }
  })
  const [kind, pick] = useState<PlanSource['source_type']>('PROJECT')
  const [id, select] = useState('')
  const [list, set] = useState<PlanSource[]>([])
  const available = sources(options, kind, true).filter(
    (item) => !list.some((source) => source.source_type === kind && source.source_id === item.id),
  )
  const save = useCommand<Plan>(async (plan) => {
    await refresh()
    close()
    navigate(path('/plans/' + plan.id))
  })
  const valid =
    !!range.start_date && !!range.end_date && range.start_date <= range.end_date && knownTimezone(zone.trim())
  return (
    <PlanForm
      title={t('new')}
      close={close}
      save={save}
      size="wide"
      ready={!!name.trim() && valid && !!list.length}
      button={c('create')}
      submit={() =>
        save.mutate({
          path: '/plans',
          options: {
            method: 'POST',
            body: { ...range, timezone: zone.trim(), name: name.trim(), sources: list },
          },
        })
      }
    >
      <label className="field">
        {t('planName')}
        <input
          className="control"
          required
          data-focus
          maxLength={120}
          value={name}
          onChange={(e) => rename(e.target.value)}
        />
      </label>
      <PlanPeriod
        start={range.start_date}
        end={range.end_date}
        change={(start_date, end_date) => choose({ start_date, end_date })}
      />
      <label className="field">
        {t('timezone')}
        <input
          className="control"
          required
          maxLength={80}
          value={zone}
          onChange={(e) => change(e.target.value)}
        />
      </label>
      {!valid && <p className="note warning">{t('invalidDates')}</p>}
      <fieldset>
        <legend>
          {t('sources')} · {list.length}
        </legend>
        <p className="small muted">{t('sourceHint')}</p>
        <div className="plan-fields">
          <label className="field">
            {t('sourceKind')}
            <select
              className="control"
              value={kind}
              onChange={(e) => {
                pick(e.target.value as typeof kind)
                select('')
              }}
            >
              {planSources.map((type) => (
                <option key={type} value={type}>
                  {t(type)}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            {t('sourceId')}
            <select className="control" value={id} onChange={(e) => select(e.target.value)}>
              <option value="">{t('choose')}</option>
              {available.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <button
          type="button"
          className="button"
          disabled={!id || list.length >= 50}
          onClick={() => {
            set([...list, { source_id: id, source_type: kind }])
            select('')
          }}
        >
          <Plus size={16} aria-hidden />
          {t('addSource')}
        </button>
        {list.map((item) => {
          const name = sources(options, item.source_type).find((m) => m.id === item.source_id)?.name
          return (
            <div key={item.source_type + item.source_id} className="plan-line">
              <span>
                {t(item.source_type)} · {name}
              </span>
              <button
                className="icon-button"
                type="button"
                aria-label={t('remove') + ' · ' + name}
                onClick={() => set(list.filter((other) => other !== item))}
              >
                <X size={15} aria-hidden />
              </button>
            </div>
          )
        })}
      </fieldset>
    </PlanForm>
  )
}

export function CreateScenario({ close, select }: { close: () => void; select: (id: string) => void }) {
  const t = useText(planText)
  const c = useText(common)
  const { plan, scenario } = usePlan()
  const [version] = useState(plan.version)
  const [name, rename] = useState('')
  const [source, pick] = useState(scenario.id)
  const refresh = usePlanRefresh()
  const save = useCommand<Scenario>(async (created) => {
    await refresh()
    close()
    select(created.id)
  })
  return (
    <PlanForm
      title={t('newScenario')}
      close={close}
      save={save}
      ready={!!name.trim()}
      button={c('create')}
      submit={() =>
        save.mutate({
          path: '/plans/' + plan.id + '/scenarios',
          options: {
            method: 'POST',
            version,
            body: { name: name.trim(), ...(source ? { source_scenario_id: source } : {}) },
          },
        })
      }
    >
      <label className="field">
        {t('scenarioName')}
        <input
          className="control"
          required
          maxLength={120}
          data-focus
          value={name}
          onChange={(e) => rename(e.target.value)}
        />
      </label>
      <label className="field">
        {t('basedOn')}
        <select className="control" value={source} onChange={(e) => pick(e.target.value)}>
          <option value="">{t('fresh')}</option>
          {plan.scenarios.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </select>
      </label>
    </PlanForm>
  )
}

export function InitiativeForm({ close }: { close: () => void }) {
  const t = useText(planText)
  const c = useText(common)
  const { plan, options } = usePlan()
  const { notify } = useSite()
  const [version] = useState(plan.version)
  const [name, rename] = useState('')
  const [project_id, pick] = useState('')
  const refresh = usePlanRefresh()
  const save = useCommand<Initiative>(async () => {
    await refresh()
    close()
    notify(t('added'))
  })
  return (
    <PlanForm
      title={t('newInitiative')}
      close={close}
      save={save}
      ready={!!name.trim() && !!project_id}
      button={c('create')}
      submit={() =>
        save.mutate({
          path: '/plans/' + plan.id + '/initiatives',
          options: { method: 'POST', version, body: { name: name.trim(), project_id } },
        })
      }
    >
      <p className="small muted">{t('initiativeHint')}</p>
      <label className="field">
        {t('initiativeName')}
        <input
          className="control"
          data-focus
          required
          value={name}
          maxLength={120}
          onChange={(e) => rename(e.target.value)}
        />
      </label>
      <label className="field">
        {t('PROJECT')}
        <select className="control" required value={project_id} onChange={(e) => pick(e.target.value)}>
          <option value="">{t('choose')}</option>
          {options.projects
            .filter((item) => item.can_manage && (!plan.project_ids || plan.project_ids.includes(item.id)))
            .map((item) => (
              <option key={item.id} value={item.id}>
                {item.key} · {item.name}
              </option>
            ))}
        </select>
      </label>
    </PlanForm>
  )
}
