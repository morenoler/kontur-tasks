import { CalendarClock, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { useState } from 'react'
import type {
  OpsService,
  OnCallShifts,
  OnCallShift,
  OnCallShiftInput,
  OnCallDuty,
} from '../../../packages/contracts/src/ops-services.js'
import { opsText } from './ops-text'
import { common, useText, useLocale } from './locale'
import { shiftIssue } from './ops-model'
import { OpsDateField, useWallTime, Zone } from './OpsDateField'
import { ResponderSelect } from './OpsServiceEditor'
import { Loading } from './frame'
import { useSite, usePages, useCommand, useInvalidate } from './work-context'
import { Blank, Dialog, Cancel, More, Submit, Problem, requireConfirmation } from './ui'
import { CheckField, useServiceQuery, useServiceTime } from './service-common'

function ShiftTime({ row }: { row: OnCallShift }) {
  const { locale } = useLocale()
  const at = new Intl.DateTimeFormat(locale, {
    timeZone: row.time_zone,
    timeStyle: 'medium',
    dateStyle: 'medium',
  })
  return (
    <span className="ops-shift-time">
      <time dateTime={row.start_at}>{at.format(new Date(row.start_at))}</time>
      {' — '}
      <time dateTime={row.end_at}>{at.format(new Date(row.end_at))}</time> · {row.time_zone}
    </span>
  )
}

type EditorProps = { service: OpsService; shifts: OnCallShift[]; row?: OnCallShift; close: () => void }
function ShiftEditor({ service, shifts, row, close }: EditorProps) {
  const t = useText(opsText),
    base = useText(common)
  const refresh = useInvalidate()
  const { notify, session } = useSite()
  const [zone, setZone] = useState(row?.time_zone ?? session.user.timezone)
  const [person, setPerson] = useState(row?.user_id ?? '')
  const [override, setOverride] = useState(row?.override ?? false)
  const from = useWallTime(zone, row?.start_at),
    to = useWallTime(zone, row?.end_at)
  const issue = shiftIssue(shifts, row?.id ?? '', from.utc, to.utc, override)
  const save = useCommand(async () => {
    await refresh('/ops/services')
    close()
    notify(t('shiftSaved'))
  })
  return (
    <Dialog size="regular" title={t(row ? 'editShift' : 'newShift')} onClose={close} busy={save.isPending}>
      <form
        className="dialog-form svc-form"
        onSubmit={(event) => {
          event.preventDefault()
          if (!from.utc || !to.utc || issue || !person || save.isPending) return
          const body: OnCallShiftInput = {
            user_id: person,
            time_zone: zone,
            start_at: from.utc,
            end_at: to.utc,
            override,
          }
          save.mutate({
            path: '/ops/services/' + service.id + '/shifts' + (row ? '/' + row.id : ''),
            options: { method: row ? 'PUT' : 'POST', version: row?.version, body },
          })
        }}
      >
        <strong>{service.team_name}</strong>
        <ResponderSelect
          projectId={service.project_id}
          teamId={service.team_id}
          label={t('responder')}
          value={person}
          change={setPerson}
        />
        <Zone value={zone} onChange={setZone} />
        <OpsDateField field={from} label={t('start')} />
        <OpsDateField field={to} label={t('end')} />
        <CheckField checked={override} onChange={setOverride} label={t('override')} />
        <p className="field-hint">{t('rangeHint')}</p>
        {from.utc && to.utc && issue && (
          <p role="alert" className="ops-warning">
            {t(issue)}
          </p>
        )}
        {save.isError && <Problem reason={save.error} />}
        <footer className="dialog-actions">
          <Cancel onClick={close} disabled={save.isPending} />
          <Submit busy={save.isPending} disabled={!person || !!issue}>
            {base('save')}
          </Submit>
        </footer>
      </form>
    </Dialog>
  )
}

function RemoveShift({ row, service, close }: { row: OnCallShift; service: OpsService; close: () => void }) {
  const t = useText(opsText),
    base = useText(common)
  const refresh = useInvalidate()
  const { notify } = useSite()
  const remove = useCommand(async () => {
    await refresh('/ops/services')
    close()
    notify(t('shiftRemoved'))
  })
  return (
    <Dialog size="small" title={t('removeShift')} busy={remove.isPending} onClose={close}>
      <form
        className="dialog-form svc-form"
        onKeyDown={requireConfirmation}
        onSubmit={(event) => {
          event.preventDefault()
          if (!remove.isPending)
            remove.mutate({
              path: '/ops/services/' + service.id + '/shifts/' + row.id,
              options: { method: 'DELETE', version: row.version },
            })
        }}
      >
        <strong>{row.user_name}</strong>
        <ShiftTime row={row} />
        <p>{t('deleteHint')}</p>
        {remove.isError && <Problem reason={remove.error} />}
        <footer className="dialog-actions">
          <Cancel onClick={close} disabled={remove.isPending} />
          <Submit danger busy={remove.isPending}>
            {base('delete')}
          </Submit>
        </footer>
      </form>
    </Dialog>
  )
}

export function ResponderCard({ service, at }: { service: OpsService; at?: string }) {
  const t = useText(opsText)
  const time = useServiceTime()
  const duty = useServiceQuery<OnCallDuty>(
    '/ops/services/' + service.id + '/duty' + (at ? '?at=' + encodeURIComponent(at) : ''),
    true,
    at ? false : 30000,
  )
  const data = duty.data
  const title = t(at ? 'dutyAt' : 'dutyNow')
  return (
    <section className="svc-panel svc-stack ops-person" aria-label={title}>
      <div className="svc-between">
        <h3>{title}</h3>
        <button
          type="button"
          className="icon-button"
          disabled={duty.isFetching}
          aria-label={t('refresh') + ' · ' + title}
          onClick={() => void duty.refetch()}
        >
          <RefreshCw size={16} aria-hidden />
        </button>
      </div>
      {duty.isError ? (
        <Problem reason={duty.error} />
      ) : !data ? (
        <Loading />
      ) : (
        <div aria-live="polite">
          <strong className="ops-name">{data.responder?.name ?? t('noDuty')}</strong>
          {data.shift && (
            <p>
              <span className="badge">{t(data.shift.override ? 'override' : 'regular')}</span>{' '}
              <ShiftTime row={data.shift} />
            </p>
          )}
          {data.fallback && data.responder && <p className="field-hint">{t('fallback')}</p>}
          <p className="field-hint">
            {t('atTime')} · <time dateTime={data.at}>{time(data.at)}</time>
          </p>
        </div>
      )}
    </section>
  )
}

function Lookup({ service }: { service: OpsService }) {
  const t = useText(opsText)
  const { session } = useSite()
  const [zone, setZone] = useState(session.user.timezone)
  const [at, setAt] = useState<string>()
  const field = useWallTime(zone)
  return (
    <div className="svc-grid">
      <form
        className="svc-panel svc-stack"
        onSubmit={(e) => {
          e.preventDefault()
          if (field.utc) setAt(field.utc)
        }}
      >
        <Zone value={zone} onChange={setZone} label={t('checkZone')} />
        <OpsDateField label={t('at')} field={field} />
        <div className="svc-line">
          <button className="button" disabled={!field.utc}>
            {t('check')}
          </button>
          {at && (
            <button
              className="button quiet"
              type="button"
              onClick={() => {
                setAt(undefined)
                field.change('')
              }}
            >
              {t('reset')}
            </button>
          )}
        </div>
      </form>
      <ResponderCard service={service} at={at} />
    </div>
  )
}

type Editing = { kind: 'edit'; row?: OnCallShift } | { kind: 'remove'; row: OnCallShift }
export default function OpsDuty({ service }: { service: OpsService }) {
  const t = useText(opsText)
  const [editor, setEditor] = useState<Editing>()
  const close = () => setEditor(undefined)
  const rows = usePages<OnCallShift>('/ops/services/' + service.id + '/shifts?limit=100', true, () => 60000)
  const can = rows.isSuccess && (rows.data.pages[0] as OnCallShifts).can_manage
  return (
    <div className="svc-stack">
      <Lookup service={service} />
      <div className="svc-between">
        <h3>
          {t('shifts')} · {service.team_name}
        </h3>
        {can && (
          <button type="button" className="button primary" onClick={() => setEditor({ kind: 'edit' })}>
            <Plus size={16} aria-hidden />
            {t('newShift')}
          </button>
        )}
      </div>
      {rows.isError ? (
        <Problem reason={rows.error} retry={() => void rows.refetch()} />
      ) : rows.isPending ? (
        <Loading />
      ) : !rows.items.length ? (
        <Blank title={t('noShifts')} icon={CalendarClock} />
      ) : (
        <div className="svc-panel">
          {rows.items.map((row) => (
            <div key={row.id} className="svc-row svc-between">
              <div className="ops-range">
                <div className="svc-line">
                  <strong>{row.user_name}</strong>
                  <span className={'badge' + (row.override ? ' warning' : '')}>
                    {t(row.override ? 'override' : 'regular')}
                  </span>
                </div>
                <ShiftTime row={row} />
              </div>
              {can && (
                <div className="svc-actions">
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={t('editShift') + ' · ' + row.user_name}
                    onClick={() => setEditor({ kind: 'edit', row })}
                  >
                    <Pencil size={16} aria-hidden />
                  </button>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={t('removeShift') + ' · ' + row.user_name}
                    onClick={() => setEditor({ kind: 'remove', row })}
                  >
                    <Trash2 size={16} aria-hidden />
                  </button>
                </div>
              )}
            </div>
          ))}
          <More list={rows} />
        </div>
      )}
      {can && editor?.kind === 'edit' && (
        <ShiftEditor row={editor.row} service={service} close={close} shifts={rows.items} />
      )}
      {can && editor?.kind === 'remove' && <RemoveShift row={editor.row} service={service} close={close} />}
    </div>
  )
}
