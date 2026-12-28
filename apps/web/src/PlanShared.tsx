import { DayStamp, DateSpan } from './DayStamp'
import type { ReactNode } from 'react'
import { useState } from 'react'
import type { PlanWarning, PlanValues } from '../../../packages/contracts/src/plans.js'
import { failure } from './identity'
import { IssueLink } from './issue-context'
import { common, useText, useLocale } from './locale'
import { usePlan, usePlanRefresh, type IssueName } from './plan-data'
import { planText } from './plan-text'
import { Cancel, Dialog, Problem, Submit, requireConfirmation } from './ui'

type Command = { error: unknown; isPending: boolean; details?: ReactNode }
export function PlanForm({
  title,
  close,
  save,
  ready,
  submit,
  children,
  button,
  size = 'regular',
  danger = false,
}: {
  title: string
  close: () => void
  save: Command
  ready: boolean
  submit: () => void
  children: ReactNode
  button?: string
  size?: 'small' | 'regular' | 'wide' | 'full'
  danger?: boolean
}) {
  const c = useText(common)
  return (
    <Dialog size={size} title={title} busy={save.isPending} onClose={close}>
      <form
        className="dialog-form plan-form"
        onKeyDown={requireConfirmation}
        onSubmit={(e) => {
          e.preventDefault()
          if (ready && !save.isPending) submit()
        }}
      >
        {children}
        <PlanActions close={close} save={save} ready={ready} button={button ?? c('save')} danger={danger} />
      </form>
    </Dialog>
  )
}
export function PlanActions({
  close,
  save,
  ready,
  button,
  danger,
}: {
  close: () => void
  save: Command
  ready: boolean
  button: string
  danger?: boolean
}) {
  const t = useText(planText)
  const refresh = usePlanRefresh()
  const stale = failure(save.error).status === 412
  return (
    <>
      {save.error != null && (
        <Problem reason={save.error}>
          {stale ? (
            <>
              {save.details}
              <p>{t('staleHint')}</p>
              <button
                className="button"
                type="button"
                onClick={async () => {
                  await refresh()
                  close()
                }}
              >
                {t('refresh')}
              </button>
            </>
          ) : (
            save.details
          )}
        </Problem>
      )}
      <div className="dialog-actions">
        <Cancel onClick={close} disabled={save.isPending} />
        <Submit busy={save.isPending} disabled={!ready || stale} danger={danger}>
          {button}
        </Submit>
      </div>
    </>
  )
}
export function NamedIssue({ value, short = false }: { value: IssueName; short?: boolean }) {
  const title = value.key + ' · ' + value.summary
  return (
    <IssueLink issueKey={value.key} title={title}>
      {short ? value.key : title}
    </IssueLink>
  )
}
export function PlanLink({ id, short = false }: { id: string; short?: boolean }) {
  const { visible } = usePlan()
  const item = visible.get(id)
  return item ? <NamedIssue value={item} short={short} /> : <>—</>
}
export function Dates({ value }: { value: Pick<PlanValues, 'start_date' | 'due_date'> }) {
  const t = useText(planText)
  if (!value.start_date && !value.due_date) return <span className="muted">{t('noDates')}</span>
  return (
    <span className="plan-dates">
      <DateSpan start={value.start_date} end={value.due_date} separator=" → " />
    </span>
  )
}
export function Proposal({ value, baseline = false }: { value: PlanValues | null; baseline?: boolean }) {
  const t = useText(planText)
  const { teams, initiatives, previousInitiatives, options } = usePlan()
  if (!value?.included) return <span className="muted">{t('notIn')}</span>
  return (
    <div className="plan-proposal">
      <Dates value={value} />
      {options.teams_enabled && (
        <span>{value.team_id ? (teams.get(value.team_id) ?? '—') : t('unassigned')}</span>
      )}
      {value.initiative_id && (
        <span>
          {t('level2')} · {(baseline ? previousInitiatives : initiatives).get(value.initiative_id) ?? '—'}
        </span>
      )}
    </div>
  )
}
export function PlanWarnings({ items }: { items: PlanWarning[] }) {
  const t = useText(planText)
  const { teams, users, visible } = usePlan()
  const [size, more] = useState(50)
  if (!items.length) return null
  return (
    <>
      <ul className="plan-warnings">
        {items.slice(0, size).map((w, i) => (
          <li key={i}>
            <strong>{t(w.code)}</strong>
            {w.issue_id && visible.has(w.issue_id) && <PlanLink id={w.issue_id} />}
            {w.related_id && visible.has(w.related_id) && (
              <>
                {' '}
                → <PlanLink id={w.related_id} />
              </>
            )}
            {w.team_id && teams.get(w.team_id) && <span>{teams.get(w.team_id)}</span>}
            {w.user_id && users.get(w.user_id) && <span>{users.get(w.user_id)}</span>}
            {w.period_start && <DayStamp day={w.period_start} />}
          </li>
        ))}
      </ul>
      {size < items.length && (
        <button type="button" className="button compact" onClick={() => more(size + 50)}>
          {t('show')}
        </button>
      )}
    </>
  )
}
export function PlanPeriod({
  start,
  end,
  change,
  min,
  max,
}: {
  start: string
  end: string
  change: (start: string, end: string) => void
  min?: string
  max?: string
}) {
  const t = useText(planText)
  return (
    <div className="plan-fields">
      <label className="field">
        {t('from')}
        <input
          type="date"
          className="control"
          required
          min={min}
          max={max}
          value={start}
          onChange={(e) => change(e.target.value, end)}
        />
      </label>
      <label className="field">
        {t('to')}
        <input
          type="date"
          className="control"
          required
          min={start || min}
          max={max}
          value={end}
          onChange={(e) => change(start, e.target.value)}
        />
      </label>
    </div>
  )
}
export function PlanAmount({ seconds }: { seconds: number }) {
  const t = useText(planText)
  const { locale } = useLocale()
  const value = (seconds / 3600).toLocaleString(locale, { maximumFractionDigits: 2 })
  return (
    <span title={seconds.toLocaleString(locale) + ' ' + t('seconds')}>
      {value} {t('hours')}
    </span>
  )
}
