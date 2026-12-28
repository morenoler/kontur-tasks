import { Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import type { SlaCalendar, SlaRange } from '../../../packages/contracts/src/service-queues.js'
import { useLocale, useText } from './locale'
import { Dialog, Cancel, Submit } from './ui'
import { queueText, calendarErrors } from './queue-text'
import { calendarIssue } from './queue-model'
import { InputField, removed, replaced, SelectField } from './service-common'

type Shift = SlaCalendar['week'][number]
const standard = { start: '09:00', end: '18:00' }
export function standardWeek() {
  return [1, 2, 3, 4, 5].map((weekday) => ({ ...standard, weekday }))
}
function ShiftRange({
  shift,
  change,
  remove,
}: {
  shift: SlaRange | Shift
  change: (value: Partial<Shift>) => void
  remove: () => void
}) {
  const t = useText(queueText)
  const { locale } = useLocale()
  const week = new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' })
  return (
    <div className="svc-line svc-shift">
      {'weekday' in shift && (
        <SelectField
          label={t('weekday')}
          value={String(shift.weekday)}
          onChange={(value) => change({ weekday: Number(value) })}
        >
          {[1, 2, 3, 4, 5, 6, 7].map((day) => (
            <option key={day} value={day}>
              {week.format(Date.UTC(2024, 0, day))}
            </option>
          ))}
        </SelectField>
      )}
      <InputField
        label={t('start')}
        required
        value={shift.start}
        maxLength={5}
        onChange={(start) => change({ start })}
      />
      <InputField
        label={t('end')}
        required
        value={shift.end}
        maxLength={5}
        onChange={(end) => change({ end })}
      />
      <button
        type="button"
        className="icon-button"
        aria-label={t('removeShift')}
        title={t('removeShift')}
        onClick={remove}
      >
        <Trash2 size={16} aria-hidden />
      </button>
    </div>
  )
}
export function SlaCalendarEditor({
  initial,
  existing,
  close,
  apply,
}: {
  initial: SlaCalendar
  existing: string[]
  close: () => void
  apply: (value: SlaCalendar) => void
}) {
  const t = useText(queueText)
  const errors = useText(calendarErrors)
  const [value, setValue] = useState(initial)
  const change = (patch: Partial<SlaCalendar>) => setValue({ ...value, ...patch })
  const { week, exceptions } = value
  const issue = existing.includes(value.code) ? 'duplicateCode' : calendarIssue(value)
  function exception(index: number, patch: Partial<SlaCalendar['exceptions'][number]>) {
    change({ exceptions: replaced(exceptions, index, { ...exceptions[index]!, ...patch }) })
  }
  return (
    <Dialog size="wide" title={t(initial.code ? 'editCalendar' : 'newCalendar')} onClose={close}>
      <form
        className="dialog-form svc-form"
        onSubmit={(event) => {
          event.preventDefault()
          if (!issue) apply({ ...value, name: value.name.trim() })
        }}
      >
        <div className="grid-pair">
          <InputField
            label={t('code')}
            required
            focus
            disabled={!!initial.code}
            value={value.code}
            maxLength={32}
            onChange={(v) => change({ code: v.toUpperCase() })}
          />
          <InputField
            label={t('calendarName')}
            required
            value={value.name}
            maxLength={120}
            onChange={(name) => change({ name })}
          />
        </div>
        <InputField
          label={t('timeZone')}
          required
          value={value.time_zone}
          maxLength={100}
          onChange={(time_zone) => change({ time_zone })}
        />
        <fieldset className="svc-group">
          <legend>{t('shifts')}</legend>
          <p className="field-hint">{t('shiftHint')}</p>
          {week.map((shift, i) => (
            <ShiftRange
              key={i}
              shift={shift}
              change={(patch) => change({ week: replaced(week, i, { ...shift, ...patch }) })}
              remove={() => change({ week: removed(week, i) })}
            />
          ))}
          <button
            type="button"
            className="button"
            disabled={week.length >= 168}
            onClick={() =>
              change({ week: [...week, { ...standard, weekday: ((week.at(-1)?.weekday ?? 0) % 7) + 1 }] })
            }
          >
            <Plus size={16} aria-hidden />
            {t('addShift')}
          </button>
        </fieldset>
        <fieldset className="svc-group">
          <legend>{t('exceptions')}</legend>
          <p className="field-hint">{t('exceptionHint')}</p>
          {exceptions.map(({ date, ranges }, i) => (
            <div className="svc-stack svc-panel" key={i}>
              <div className="svc-line">
                <InputField
                  label={t('date')}
                  type="date"
                  required
                  value={date}
                  onChange={(newDate) => exception(i, { date: newDate })}
                />
                {!ranges.length && <span className="muted">{t('dayOff')}</span>}
                <button
                  type="button"
                  aria-label={t('removeException')}
                  title={t('removeException')}
                  className="icon-button"
                  onClick={() => change({ exceptions: removed(exceptions, i) })}
                >
                  <Trash2 size={16} aria-hidden />
                </button>
              </div>
              {ranges.map((range, n) => (
                <ShiftRange
                  key={n}
                  shift={range}
                  change={(patch) => exception(i, { ranges: replaced(ranges, n, { ...range, ...patch }) })}
                  remove={() => exception(i, { ranges: removed(ranges, n) })}
                />
              ))}
              <button
                type="button"
                className="button"
                disabled={ranges.length >= 24}
                onClick={() => exception(i, { ranges: [...ranges, standard] })}
              >
                <Plus size={16} aria-hidden />
                {t('addShift')}
              </button>
            </div>
          ))}
          <button
            type="button"
            className="button"
            disabled={exceptions.length >= 1000}
            onClick={() => change({ exceptions: [...exceptions, { date: '', ranges: [] }] })}
          >
            <Plus size={16} aria-hidden />
            {t('addException')}
          </button>
        </fieldset>
        {issue && (
          <p role="alert" className="field-error">
            {errors(issue)}
          </p>
        )}
        <footer className="dialog-actions">
          <Cancel onClick={close} />
          <Submit busy={false} disabled={!!issue}>
            {t('apply')}
          </Submit>
        </footer>
      </form>
    </Dialog>
  )
}
