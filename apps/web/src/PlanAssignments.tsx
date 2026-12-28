import { DayStamp } from './DayStamp'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import type { AllocationResult, PlanAllocation } from '../../../packages/contracts/src/plans.js'
import { allocationHeader, allocationKinds } from '../../../packages/contracts/src/plan-options.js'
import { exchangeText } from './exchange-text'
import { common, useText } from './locale'
import { usePlan, usePatchScenario, usePlanRefresh } from './plan-data'
import { allocationCsv, duration, weekOf, type Measure } from './plan-model'
import { planText } from './plan-text'
import { PlanAmount, PlanActions } from './PlanShared'
import { Cancel, Dialog, Problem, requireConfirmation } from './ui'
import { useCommand, useSite } from './work-context'

function RowInput({
  row,
  submit,
  cancel,
}: {
  row?: PlanAllocation
  submit: (v: PlanAllocation) => void
  cancel: () => void
}) {
  const t = useText(planText)
  const c = useText(common)
  const { plan, scenario, options } = usePlan()
  const [user, select] = useState(row?.user_id ?? '')
  const [week, choose] = useState(row?.week_start ?? '')
  const [kind, pick] = useState<PlanAllocation['kind']>(row?.kind ?? 'WORK')
  const [issue, assign] = useState(row?.issue_id ?? '')
  const [measure, unit] = useState<Measure>(row ? 'seconds' : 'percent')
  const [amount, enter] = useState(String(row?.seconds ?? ''))
  const seconds = duration(measure, amount)
  const inPlan =
    week &&
    weekOf(week).period_start === week &&
    weekOf(week).period_end >= plan.start_date &&
    week <= plan.end_date
  const ready = !!user && !!inPlan && (kind !== 'WORK' || !!issue) && seconds !== null
  return (
    <fieldset>
      <legend>{t(row ? 'assignment' : 'addRow')}</legend>
      <div className="plan-fields">
        <label className="field">
          {t('person')}
          <select className="control" value={user} onChange={(e) => select(e.target.value)}>
            <option value="">{t('choose')}</option>
            {options.users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          {t('monday')}
          <input
            className="control"
            type="date"
            min={weekOf(plan.start_date).period_start}
            max={plan.end_date}
            value={week}
            onChange={(e) => choose(e.target.value)}
          />
        </label>
        <label className="field">
          {t('assignment')}
          <select
            className="control"
            value={kind}
            onChange={(e) => {
              pick(e.target.value as typeof kind)
              if (e.target.value === 'LEAVE') assign('')
            }}
          >
            {allocationKinds.map((k) => (
              <option key={k} value={k}>
                {t(k)}
              </option>
            ))}
          </select>
        </label>
        {kind !== 'LEAVE' && (
          <label className="field">
            {t('level0')}
            <select className="control" value={issue} onChange={(e) => assign(e.target.value)}>
              <option value="">{t(kind === 'WORK' ? 'choose' : 'none')}</option>
              {scenario.issues
                .filter((item) => item.included)
                .map((item) => (
                  <option key={item.issue_id} value={item.issue_id}>
                    {item.key} · {item.summary}
                  </option>
                ))}
            </select>
          </label>
        )}
        <label className="field">
          {t('measure')}
          <select className="control" value={measure} onChange={(e) => unit(e.target.value as Measure)}>
            <option value="percent">{t('percent')}</option>
            <option value="days">{t('days')}</option>
            <option value="seconds">{t('time')}</option>
          </select>
        </label>
        <label className="field">
          {t('quantity')}
          <input
            className="control"
            type="number"
            min={0}
            step={measure === 'seconds' ? 1 : 0.01}
            value={amount}
            onChange={(e) => enter(e.target.value)}
          />
        </label>
      </div>
      {week && !inPlan && <p className="note warning">{t('PLAN_WEEK')}</p>}
      {amount && seconds === null && <p className="note warning">{t('ONE_DURATION')}</p>}
      <div className="plan-line">
        {seconds !== null && (
          <small className="muted">
            <PlanAmount seconds={seconds} /> · {seconds} {t('seconds')}
          </small>
        )}
        <div className="plan-actions">
          {row && (
            <button className="button plain" type="button" onClick={cancel}>
              {c('cancel')}
            </button>
          )}
          <button
            type="button"
            className="button"
            disabled={!ready}
            onClick={() => {
              if (!ready || seconds === null) return
              submit({
                user_id: user,
                week_start: week,
                issue_id: kind === 'LEAVE' ? null : issue || null,
                kind,
                seconds,
              })
              enter('')
            }}
          >
            <Plus size={15} aria-hidden />
            {row ? c('save') : t('addRow')}
          </button>
        </div>
      </div>
    </fieldset>
  )
}

function Cards({
  rows,
  update,
  edit,
  index,
}: {
  rows: PlanAllocation[]
  update: (rows: PlanAllocation[]) => void
  edit: (index: number) => void
  index: number
}) {
  const t = useText(planText)
  const c = useText(common)
  const { users, issues } = usePlan()
  const [limit, more] = useState(40)
  return (
    <div className="plan-options">
      {rows.slice(0, limit).map((row, i) => (
        <div key={i} className="plan-alloc">
          <div>
            <b>
              {i + 1} · {users.get(row.user_id)} · <DayStamp day={row.week_start} />
            </b>
            <small>
              {t(row.kind)} {row.issue_id && issues.get(row.issue_id)?.key} ·{' '}
              <PlanAmount seconds={row.seconds} />
            </small>
          </div>
          <div className="plan-actions">
            <button
              className="icon-button"
              disabled={index >= 0}
              type="button"
              aria-label={c('edit') + ' · ' + (i + 1)}
              onClick={() => edit(i)}
            >
              <Pencil size={15} aria-hidden />
            </button>
            <button
              className="icon-button"
              disabled={index >= 0}
              type="button"
              aria-label={t('remove') + ' · ' + (i + 1)}
              onClick={() => update(rows.filter((_, k) => k !== i))}
            >
              <Trash2 size={15} aria-hidden />
            </button>
          </div>
        </div>
      ))}
      {rows.length > limit && (
        <button className="button compact" type="button" onClick={() => more(limit + 40)}>
          {t('show')}
        </button>
      )}
    </div>
  )
}
function CsvInput({ csv, change }: { csv: string; change: (value: string) => void }) {
  const t = useText(planText)
  const { scenario, options } = usePlan()
  const [failed, set] = useState(false)
  const [reading, wait] = useState(false)
  async function load(file?: File) {
    change('')
    if (!file) return
    wait(true)
    set(false)
    try {
      if (file.size > 1_000_000) {
        set(true)
        return
      }
      const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
      change(text)
    } catch {
      set(true)
    } finally {
      wait(false)
    }
  }
  return (
    <>
      <p className="small">{t('importHint')}</p>
      <label className="field">
        {t('csvFile')}
        <input
          className="control"
          type="file"
          accept=".csv,text/csv"
          disabled={reading}
          onChange={(e) => void load(e.target.files?.[0])}
        />
      </label>
      <label className="field">
        {t('csv')}
        <textarea
          className="control"
          rows={6}
          disabled={reading}
          value={csv}
          placeholder={allocationHeader}
          onChange={(e) => {
            change(e.target.value)
            set(false)
          }}
        />
      </label>
      {failed && (
        <p role="alert" className="note warning">
          {t('csvFailed')}
        </p>
      )}
      <details>
        <summary>{t('ids')}</summary>
        <div className="plan-options">
          {options.users.map((u) => (
            <p key={u.id}>
              {u.name} · <code>{u.id}</code>
            </p>
          ))}
          {scenario.issues.map((i) => (
            <p key={i.issue_id}>
              {i.key} · <code>{i.issue_id}</code>
            </p>
          ))}
        </div>
      </details>
    </>
  )
}

function Errors({ rows, csv }: { rows: AllocationResult['errors']; csv: boolean }) {
  const t = useText(planText)
  const e = useText(exchangeText)
  const [limit, more] = useState(40)
  return (
    <div role="alert" className="note warning plan-options">
      {rows.slice(0, limit).map(({ field, row, code }, i) => (
        <p key={i}>
          {t('row')} {csv ? row : Math.max(1, row - 1)} · {field} ·{' '}
          {Object.hasOwn(planText, code)
            ? t(code as keyof typeof planText)
            : Object.hasOwn(exchangeText, code)
              ? e(code as keyof typeof exchangeText)
              : code}
        </p>
      ))}
      {rows.length > limit && (
        <button type="button" onClick={() => more(limit + 40)} className="button">
          {t('show')}
        </button>
      )}
    </div>
  )
}

export function AssignmentDialog({ csv: upload, close }: { csv: boolean; close: () => void }) {
  const t = useText(planText)
  const save = usePatchScenario(close)
  const { notify } = useSite()
  const refresh = usePlanRefresh()
  const [rows, set] = useState(save.initial.allocations)
  const [index, edit] = useState(-1)
  const [text, change] = useState('')
  const [checked, reviewed] = useState<AllocationResult>()
  const [confirm, toggle] = useState(false)
  const resource = '/scenarios/' + save.initial.id + '/allocations/import'
  const step = useCommand<AllocationResult>(async (next) => {
    if (next.applied) {
      await refresh()
      close()
      notify(t('saved'))
    } else reviewed(next)
  })
  const busy = step.isPending || save.isPending
  const csv = upload ? text : allocationCsv(rows)
  const large = csv.length > 1000000 || new Blob([JSON.stringify({ csv, dry_run: false })]).size > 1024 * 1024
  const valid = !!checked?.valid
  const changed = upload ? !!csv.trim() : JSON.stringify(rows) !== JSON.stringify(save.initial.allocations)
  function reset() {
    reviewed(undefined)
    toggle(false)
    step.reset()
    save.reset()
  }
  function command(dry_run: boolean) {
    if (!upload && !dry_run) {
      save.patch({ allocations: rows })
      return
    }
    if (!upload && !rows.length) {
      reviewed({ valid: true, applied: false, version: save.initial.version, count: 0, errors: [] })
      return
    }
    step.mutate({
      path: resource,
      options: { method: 'POST', version: save.initial.version, body: { csv, dry_run } },
    })
  }
  return (
    <Dialog size="wide" title={t(upload ? 'import' : 'assignments')} onClose={close} busy={busy}>
      <form
        className="dialog-form plan-form"
        onKeyDown={requireConfirmation}
        onSubmit={(e) => {
          e.preventDefault()
          if (valid && (!upload || confirm) && !busy) command(false)
        }}
      >
        <p className="small muted">{t('workHint')}</p>
        <fieldset disabled={busy} className="plan-batch">
          {upload ? (
            <CsvInput
              csv={text}
              change={(value) => {
                reset()
                change(value)
              }}
            />
          ) : (
            <>
              <RowInput
                key={index}
                row={rows[index]}
                cancel={() => edit(-1)}
                submit={(row) => {
                  reset()
                  set(index < 0 ? [...rows, row] : rows.map((old, i) => (i === index ? row : old)))
                  edit(-1)
                }}
              />
              <Cards
                rows={rows}
                index={index}
                edit={(i) => {
                  reset()
                  edit(i)
                }}
                update={(next) => {
                  reset()
                  set(next)
                }}
              />
            </>
          )}
          {large && (
            <p className="note warning" role="alert">
              {t('csvFailed')}
            </p>
          )}
          <button
            type="button"
            className="button"
            disabled={!changed || index >= 0 || busy || large}
            onClick={() => {
              reset()
              command(true)
            }}
          >
            {t(upload ? 'previewCsv' : 'previewAssignments')}
          </button>
        </fieldset>
        {checked?.errors.length ? <Errors rows={checked.errors} csv={upload} /> : null}
        {valid ? (
          <>
            <p className="note" role="status">
              {t('valid')} · {checked?.count}
            </p>
            {upload && (
              <label className="plan-check">
                <input type="checkbox" checked={confirm} onChange={(e) => toggle(e.target.checked)} />
                {t('confirmCsv')}
              </label>
            )}
            <PlanActions
              close={close}
              save={upload ? step : save}
              ready={!upload || confirm}
              button={t(upload ? 'replace' : 'saveAssignments')}
            />
          </>
        ) : (
          <>
            {step.isError && <Problem reason={step.error} />}
            <div className="dialog-actions">
              <Cancel onClick={close} disabled={busy} />
            </div>
          </>
        )}
      </form>
    </Dialog>
  )
}
