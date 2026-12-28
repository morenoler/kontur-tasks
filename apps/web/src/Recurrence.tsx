import { useQuery } from '@tanstack/react-query'
import { Pause, Play, Repeat2, Save } from 'lucide-react'
import { useState } from 'react'
import type { Recurrence, RecurrenceInput } from '../../../packages/contracts/src/rules.js'
import type { IssueDetail } from '../../../packages/contracts/src/types.js'
import { Loading } from './frame'
import { failure } from './identity'
import { useRefreshIssues } from './issue-context'
import { common, useLocale, useText } from './locale'
import { knownTimezone } from './organization'
import { formatDate } from './projects'
import { repeatText } from './repeat-text'
import { ClockFields } from './RuleFields'
import { Cancel, Dialog, Problem, Submit, requireConfirmation } from './ui'
import { localDay } from './view-dates'
import { useCommand, useSite } from './work-context'
import './styles/rules.css'
function fromSchedule(plan: Recurrence): RecurrenceInput {
  const {
    anchor_date,
    time,
    time_zone,
    frequency,
    interval,
    mode,
    end_date,
    shift_dates,
    include_children,
    paused,
  } = plan
  return {
    anchor_date,
    time,
    time_zone,
    frequency,
    interval,
    mode,
    end_date,
    shift_dates,
    include_children,
    paused,
  }
}
function Overview({ plan }: { plan: Recurrence }) {
  const t = useText(repeatText),
    { locale } = useLocale()
  return (
    <div className="rule-snapshot">
      <div className="rule-between">
        <strong>
          {t(plan.mode)} · {plan.interval} · {t(plan.frequency)}
        </strong>
        <span className={'badge dot ' + (plan.paused ? 'amber' : 'positive')}>
          {t(plan.paused ? 'paused' : 'active')}
        </span>
      </div>
      <div>
        {t('anchor')} · {formatDate(plan.anchor_date, locale, plan.time_zone)} · {plan.time} ·{' '}
        {plan.time_zone}
      </div>
      {!plan.paused && (
        <div>
          {t('next')} ·{' '}
          {plan.next_at
            ? formatDate(plan.next_at, locale, plan.time_zone, true)
            : t(plan.mode === 'COMPLETION' ? 'wait' : 'none')}
        </div>
      )}
    </div>
  )
}
type Context = { issue: IssueDetail; close: () => void }
function Configure({
  issue,
  plan,
  close,
  canChange,
  reload,
}: Context & { plan: Recurrence | null; canChange: boolean; reload: () => void }) {
  const t = useText(repeatText),
    base = useText(common),
    {
      session: { user },
      notify,
    } = useSite()
  const [version] = useState(issue.version)
  const [value, set] = useState<RecurrenceInput>(() =>
    plan
      ? fromSchedule(plan)
      : {
          time: '09:00',
          time_zone: user.timezone,
          anchor_date: localDay(user.timezone),
          end_date: null,
          frequency: 'WEEK',
          interval: 1,
          mode: 'CALENDAR',
          include_children: false,
          shift_dates: true,
          paused: false,
        },
  )
  const [removing, remove] = useState(false)
  const refresh = useRefreshIssues()
  const path = '/issues/' + issue.id + '/recurrence'
  const save = useCommand<Recurrence | undefined>(async (response) => {
    await refresh()
    notify(t(response ? 'saved' : 'disabled'))
    close()
  })
  const stale = issue.version !== version || failure(save.error).status === 412
  const invalidDate = !!value.end_date && value.end_date < value.anchor_date
  const valid =
    !invalidDate &&
    value.anchor_date &&
    knownTimezone(value.time_zone) &&
    value.time &&
    Number.isInteger(value.interval) &&
    value.interval >= 1 &&
    value.interval <= 365
  function persist(body: RecurrenceInput) {
    if (!save.isPending) save.mutate({ path, options: { method: 'PUT', body, version: issue.version } })
  }
  return (
    <Dialog size="wide" title={t('recurrence') + ' · ' + issue.key} onClose={close} busy={save.isPending}>
      <form
        className="dialog-form"
        noValidate
        onKeyDown={stale ? requireConfirmation : undefined}
        onSubmit={(e) => {
          e.preventDefault()
          if (canChange && valid && !removing) persist(value)
        }}
      >
        {plan ? <Overview plan={plan} /> : !canChange && <p>{t('notSet')}</p>}
        {canChange && plan && (
          <div className="rule-buttons">
            <button
              type="button"
              className="button"
              disabled={save.isPending || stale}
              onClick={() => persist({ ...fromSchedule(plan), paused: !plan.paused })}
            >
              {plan.paused ? <Play size={14} aria-hidden /> : <Pause size={14} aria-hidden />}
              {t(plan.paused ? 'resume' : 'pause')}
            </button>
            <button
              type="button"
              className="button"
              disabled={save.isPending || stale}
              onClick={() => remove(true)}
            >
              {t('cancel')}
            </button>
          </div>
        )}
        {canChange && (
          <fieldset className="rule-form" disabled={save.isPending}>
            <p className="small muted">{t('copy')}</p>
            <label className="field">
              {t('mode')}
              <select
                className="control"
                value={value.mode}
                onChange={(e) => set({ ...value, mode: e.target.value as RecurrenceInput['mode'] })}
              >
                {(['CALENDAR', 'COMPLETION'] as const).map((v) => (
                  <option key={v} value={v}>
                    {t(v)}
                  </option>
                ))}
              </select>
            </label>
            <div className="grid-pair">
              <label className="field">
                {t('interval')}
                <input
                  className="control"
                  type="number"
                  min={1}
                  max={365}
                  step={1}
                  required
                  value={value.interval || ''}
                  onChange={(e) => set({ ...value, interval: Number(e.target.value) })}
                />
              </label>
              <label className="field">
                {t('frequency')}
                <select
                  className="control"
                  value={value.frequency}
                  onChange={(e) =>
                    set({ ...value, frequency: e.target.value as RecurrenceInput['frequency'] })
                  }
                >
                  {(['DAY', 'WEEK', 'MONTH'] as const).map((v) => (
                    <option key={v} value={v}>
                      {t(v)}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {value.frequency === 'MONTH' && <p className="field-hint">{t('month')}</p>}
            <div className="grid-pair">
              <label className="field">
                {t('anchor')}
                <input
                  className="control"
                  type="date"
                  required
                  value={value.anchor_date}
                  onChange={(e) => set({ ...value, anchor_date: e.target.value })}
                />
              </label>
              <label className="field">
                {t('end')}
                <input
                  className="control"
                  type="date"
                  min={value.anchor_date}
                  aria-invalid={invalidDate}
                  value={value.end_date ?? ''}
                  onChange={(e) => set({ ...value, end_date: e.target.value || null })}
                />
                {invalidDate && (
                  <span className="field-error" role="alert">
                    {t('invalid')}
                  </span>
                )}
              </label>
            </div>
            <ClockFields value={value} set={(clock) => set({ ...value, ...clock })} />
            <label className="check">
              <input
                type="checkbox"
                checked={value.shift_dates}
                onChange={(e) => set({ ...value, shift_dates: e.target.checked })}
              />
              {t('shift')}
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={value.include_children}
                onChange={(e) => set({ ...value, include_children: e.target.checked })}
              />
              {t('children')}
            </label>
          </fieldset>
        )}
        {save.isError && !removing && !stale && <Problem reason={save.error} />}
        {stale && (
          <Problem reason={{ status: 412 }} retry={reload}>
            {t('stale')}
          </Problem>
        )}
        <footer className="dialog-actions">
          <Cancel onClick={close} disabled={save.isPending} />
          {canChange && (
            <Submit busy={save.isPending} icon={Save} disabled={!valid}>
              {stale ? t('replace') : base('save')}
            </Submit>
          )}
        </footer>
      </form>
      {removing && (
        <Dialog title={t('cancel')} size="small" busy={save.isPending} onClose={() => remove(false)}>
          <div className="dialog-form">
            <strong>
              {issue.key} · {issue.summary}
            </strong>
            <p>{t('confirm')}</p>
            {save.isError && <Problem reason={save.error} />}
            <footer className="dialog-actions">
              <Cancel onClick={() => remove(false)} disabled={save.isPending} />
              <button
                type="button"
                className="button danger"
                disabled={save.isPending || stale}
                onClick={() => save.mutate({ path, options: { method: 'DELETE', version: issue.version } })}
              >
                {t('cancel')}
              </button>
            </footer>
          </div>
        </Dialog>
      )}
    </Dialog>
  )
}
export function RepeatAction({ issue, canChange }: { issue: IssueDetail; canChange: boolean }) {
  const { api, key } = useSite()
  const t = useText(repeatText)
  const [open, show] = useState(false)
  const refresh = useRefreshIssues()
  const path = '/issues/' + issue.id + '/recurrence'
  const query = useQuery({
    queryKey: [...key, path],
    queryFn: ({ signal }) => api.request<{ recurrence: Recurrence | null }>(path, { signal }),
    enabled: open,
    refetchOnMount: 'always',
    gcTime: 0,
  })
  const close = () => show(false)
  return (
    <>
      <button className="button compact" type="button" onClick={() => show(true)}>
        <Repeat2 size={15} aria-hidden />
        {t('recurrence')}
      </button>
      {open &&
        (query.isSuccess ? (
          <Configure
            issue={issue}
            plan={query.data.recurrence}
            close={close}
            canChange={canChange}
            reload={() => void refresh()}
          />
        ) : (
          <Dialog title={t('recurrence')} onClose={close}>
            {query.isError ? (
              <Problem reason={query.error} retry={() => void query.refetch()} />
            ) : (
              <Loading />
            )}
          </Dialog>
        ))}
    </>
  )
}
