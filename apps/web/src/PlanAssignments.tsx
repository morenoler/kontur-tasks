import { DayStamp } from './DayStamp'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import type { AllocationResult, PlanAllocation } from '../../../packages/contracts/src/plans.js'
import { allocationHeader, allocationKinds } from '../../../packages/contracts/src/plan-options.js'
import { exchangeText } from './exchange-text'
import { common, useText } from './locale'
import { usePlan } from './plan-data'
import { allocationCsv, duration, weekOf, type Measure } from './plan-model'
import { planText } from './plan-text'
import { PlanAmount } from './PlanShared'
import { Cancel, Dialog, Problem, Submit, requireConfirmation } from './ui'
import { useAssignments } from './assignment-commands'
import { AllocationReview } from './AllocationReview'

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
function CsvInput({
  csv,
  change,
  failed,
  fail,
  wait,
  reset,
}: {
  csv: string
  change: (value: string) => void
  failed: boolean
  fail: (value: boolean) => void
  wait: (value: boolean) => void
  reset: () => void
}) {
  const t = useText(planText)
  const { scenario, options } = usePlan()
  async function load(file?: File) {
    if (!file) return
    reset()
    wait(true)
    try {
      if (file.size > 1_000_000) {
        fail(true)
        return
      }
      const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
      change(text)
    } catch {
      fail(true)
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
          onChange={(e) => {
            const file = e.target.files?.[0]
            e.target.value = ''
            void load(file)
          }}
        />
      </label>
      <label className="field">
        {t('csv')}
        <textarea
          className="control"
          rows={6}
          value={csv}
          placeholder={allocationHeader}
          onChange={(e) => {
            change(e.target.value)
          }}
        />
      </label>
      {failed && (
        <p role="alert" className="note warning">
          {t('csvFailed')}
          {csv && ' ' + t('readPreserved')}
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
  const { scenario } = usePlan()
  const [rows, set] = useState(scenario.allocations)
  const [index, edit] = useState(-1)
  const [text, change] = useState('')
  const [reading, wait] = useState(false)
  const [failed, fail] = useState(false)
  const csv = upload ? text : allocationCsv(rows)
  const large =
    csv.length > 1000000 ||
    new Blob([JSON.stringify({ csv, dry_run: true, include_preview: true })]).size > 1024 * 1024
  const draft = useAssignments(upload, rows, csv, close)
  const { review, base, confirmation, confirm, toggle, stale, checked } = draft
  const busy = reading || draft.busy
  const changed = upload ? !!csv.trim() : JSON.stringify(rows) !== JSON.stringify(base.allocations)
  function reset() {
    fail(false)
    draft.reset()
  }
  return (
    <Dialog size="wide" title={t(upload ? 'import' : 'assignments')} onClose={close} busy={busy}>
      <form
        className="dialog-form plan-form"
        onKeyDown={requireConfirmation}
        onSubmit={(e) => {
          e.preventDefault()
          if (!busy) draft.apply()
        }}
      >
        <p className="small muted">{t('workHint')}</p>
        <fieldset disabled={busy} className="plan-batch">
          {upload ? (
            <CsvInput
              csv={text}
              failed={failed}
              fail={fail}
              wait={wait}
              reset={reset}
              change={(value) => {
                reset()
                change(value)
              }}
            />
          ) : (
            <>
              <div onChange={reset}>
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
              </div>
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
            disabled={!changed || index >= 0 || busy || large || stale}
            onClick={() => {
              fail(false)
              draft.preview()
            }}
          >
            {t(upload ? 'previewCsv' : 'previewAssignments')}
          </button>
        </fieldset>
        {checked?.errors.length ? <Errors rows={checked.errors} csv={upload} /> : null}
        {review && (
          <>
            <p className="note" role="status">
              {t('valid')} · {checked?.count}
              {draft.updated && ' · ' + t('latestReviewed')}
            </p>
            <AllocationReview result={review} name={base.name} version={base.version} />
            {confirmation && !!review.affected.length && (
              <label className="plan-check">
                <input
                  type="checkbox"
                  checked={confirm && !stale}
                  disabled={busy || stale}
                  onChange={(e) => toggle(e.target.checked)}
                />
                {t('confirmCsv')}
              </label>
            )}
          </>
        )}
        {!review && checked?.valid && (
          <p className="note warning" role="alert">
            {t('lostPreview')}
          </p>
        )}
        {draft.error != null && (
          <Problem reason={draft.error}>
            {stale ? (
              <>
                <p>{t('latestHint')}</p>
                <button type="button" className="button" disabled={busy} onClick={() => void draft.latest()}>
                  {t('latestPreview')}
                </button>
              </>
            ) : (
              !review && (
                <button type="button" className="button" disabled={busy} onClick={() => draft.preview()}>
                  {t('retryPreview')}
                </button>
              )
            )}
          </Problem>
        )}
        <div className="dialog-actions">
          <Cancel onClick={close} disabled={busy} />
          {review && (
            <Submit busy={busy} disabled={!draft.ready || busy} danger={review.removed > 0}>
              {t(upload ? 'replace' : 'saveAssignments')}
            </Submit>
          )}
        </div>
      </form>
    </Dialog>
  )
}
