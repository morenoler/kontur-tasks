import { Check, Pencil, Plus, RefreshCw } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import type { OpsService } from '../../../packages/contracts/src/ops-services.js'
import type {
  OpsProblem,
  Incident,
  ProblemInput,
  ProblemEdit,
} from '../../../packages/contracts/src/ops-incidents.js'
import { incidentText } from './ops-incident-text'
import { useOpsWorkspace } from './ops-workspace'
import { common, useText } from './locale'
import { useSite, useCommand, useInvalidate } from './work-context'
import { CheckField, InputField, toggled } from './service-common'
import { Problem, Dialog, Cancel, Submit, Blank, More, requireConfirmation } from './ui'
import { Loading } from './frame'

type EditorProps = { service: OpsService; problem?: OpsProblem; incident?: Incident; close: () => void }
export function ProblemEditor({ service, problem, incident, close }: EditorProps) {
  const t = useText(incidentText),
    base = useText(common)
  const refresh = useInvalidate()
  const [name, setName] = useState(problem?.issue.summary ?? '')
  const [cause, setCause] = useState(problem?.root_cause ?? '')
  const [solution, setSolution] = useState(problem?.workaround ?? '')
  const linked = problem?.incidents ?? (incident ? [{ ...incident.issue, id: incident.id }] : [])
  const [ids, setIds] = useState(() => linked.map((row) => row.id))
  const rows = useOpsWorkspace(service.id, 'incidents', true)
  const options = [
    ...linked,
    ...rows.items
      .filter((row) => !linked.some((current) => current.id === row.id))
      .map((row) => ({ ...row.issue, id: row.id })),
  ]
  const ready = !!name.trim() && ids.length <= 100
  const save = useCommand(async () => {
    await refresh('/ops/services/' + service.id + '/workspace', '/ops/incidents/', '/issues')
    close()
  })
  return (
    <Dialog
      size="wide"
      title={t(problem ? 'editProblem' : 'newProblem')}
      onClose={close}
      busy={save.isPending}
    >
      <form
        className="dialog-form svc-form"
        onSubmit={(event) => {
          event.preventDefault()
          if (!ready || save.isPending) return
          const edit: ProblemEdit = {
            root_cause: cause.trim(),
            workaround: solution.trim(),
            incident_ids: ids,
          }
          if (problem)
            save.mutate({
              path: '/ops/problems/' + problem.id,
              options: { method: 'PUT', version: problem.version, body: edit },
            })
          else {
            const body: ProblemInput = { ...edit, summary: name.trim(), service_id: service.id }
            save.mutate({ path: '/ops/problems', options: { method: 'POST', body } })
          }
        }}
      >
        {problem ? (
          <strong>
            {problem.issue.key} · {name}
          </strong>
        ) : (
          <InputField
            value={name}
            onChange={setName}
            label={t('problemSummary')}
            required
            focus
            maxLength={255}
          />
        )}
        <label className="field">
          {t('rootCause')}
          <textarea
            className="control"
            rows={3}
            value={cause}
            maxLength={8000}
            onChange={(e) => setCause(e.target.value)}
          />
        </label>
        <label className="field">
          {t('workaround')}
          <textarea
            className="control"
            rows={3}
            value={solution}
            maxLength={8000}
            onChange={(e) => setSolution(e.target.value)}
          />
        </label>
        <fieldset className="svc-group">
          <legend>
            {t('relatedIncidents')} · {ids.length}/100
          </legend>
          <p className="field-hint">{t('problemHint')}</p>
          {rows.isError ? (
            <Problem reason={rows.error} retry={() => void rows.refetch()} />
          ) : (
            <>
              {rows.isSuccess && !options.length && <p>{t('noIncidents')}</p>}
              <div>
                {options.map((row) => (
                  <CheckField
                    key={row.id}
                    label={row.key + ' · ' + row.summary}
                    checked={ids.includes(row.id)}
                    disabled={row.id === incident?.id || (!ids.includes(row.id) && ids.length >= 100)}
                    onChange={() => setIds(toggled(ids, row.id))}
                  />
                ))}
              </div>
              <More list={rows} />
            </>
          )}
        </fieldset>
        {save.isError && <Problem reason={save.error} />}
        <footer className="dialog-actions">
          <Cancel onClick={close} disabled={save.isPending} />
          <Submit busy={save.isPending} disabled={!ready || !rows.canRespond}>
            {problem ? base('save') : t('create')}
          </Submit>
        </footer>
      </form>
    </Dialog>
  )
}

function CloseProblem({ problem, close }: { problem: OpsProblem; close: () => void }) {
  const t = useText(incidentText)
  const refresh = useInvalidate()
  const save = useCommand(async () => {
    await refresh('/ops/services/' + problem.service_id + '/workspace', '/ops/incidents/', '/issues')
    close()
  })
  return (
    <Dialog size="small" title={t('closeProblem')} busy={save.isPending} onClose={close}>
      <form
        className="dialog-form svc-form"
        onKeyDown={requireConfirmation}
        onSubmit={(e) => {
          e.preventDefault()
          if (!save.isPending)
            save.mutate({
              path: '/ops/problems/' + problem.id + '/close',
              options: { method: 'POST', version: problem.version, body: {} },
            })
        }}
      >
        <strong>
          {problem.issue.key} · {problem.issue.summary}
        </strong>
        <p>{t('confirmProblem')}</p>
        {save.isError && <Problem reason={save.error} />}
        <footer className="dialog-actions">
          <Cancel onClick={close} disabled={save.isPending} />
          <Submit busy={save.isPending}>{t('closeProblem')}</Submit>
        </footer>
      </form>
    </Dialog>
  )
}

export default function OpsProblems({ service, open }: { service: OpsService; open: (id: string) => void }) {
  const t = useText(incidentText)
  const { path } = useSite()
  const [closed, setClosed] = useState(false)
  const [edit, setEdit] = useState<'new' | OpsProblem>()
  const [closing, setClosing] = useState<OpsProblem>()
  const rows = useOpsWorkspace(service.id, 'problems', closed)
  return (
    <section className="svc-stack" aria-label={t('problems')}>
      <div className="svc-between">
        <h3>{t('problems')}</h3>
        <div className="svc-line">
          <CheckField label={t('includeClosed')} checked={closed} onChange={setClosed} />
          <button
            type="button"
            className="icon-button"
            disabled={rows.isFetching}
            aria-label={t('refresh')}
            onClick={() => void rows.refetch()}
          >
            <RefreshCw size={16} aria-hidden />
          </button>
          {rows.canRespond && (
            <button type="button" className="button primary" onClick={() => setEdit('new')}>
              <Plus size={16} aria-hidden />
              {t('newProblem')}
            </button>
          )}
        </div>
      </div>
      {rows.isError ? (
        <Problem reason={rows.error} retry={() => void rows.refetch()} />
      ) : rows.isPending ? (
        <Loading />
      ) : !rows.items.length ? (
        <Blank title={t('noProblems')} hint={t('problemHint')} />
      ) : (
        rows.items.map((row) => (
          <article key={row.id} className="svc-panel svc-stack">
            <div className="svc-between">
              <Link className="svc-link" to={path('/i/' + row.issue.key)}>
                <strong>
                  {row.issue.key} · {row.issue.summary}
                </strong>
              </Link>
              <span className={'badge' + (row.closed ? ' positive' : '')}>
                {t(row.closed ? 'problemClosed' : 'problemOpen')}
              </span>
            </div>
            <div className="svc-grid">
              <div>
                <h4>{t('rootCause')}</h4>
                <p className="ops-pre">{row.root_cause || t('noData')}</p>
              </div>
              <div>
                <h4>{t('workaround')}</h4>
                <p className="ops-pre">{row.workaround || t('noData')}</p>
              </div>
            </div>
            <div>
              <h4>{t('relatedIncidents')}</h4>
              {row.incidents.map((item) => (
                <div key={item.id}>
                  <button type="button" className="svc-link" onClick={() => open(item.id)}>
                    {item.key} · {item.summary}
                  </button>
                </div>
              ))}
            </div>
            {rows.canRespond && !row.closed && (!row.root_cause.trim() || !row.workaround.trim()) && (
              <p className="field-hint">{t('needCause')}</p>
            )}
            {rows.canRespond && !row.closed && (
              <div className="svc-actions">
                <button className="button" type="button" onClick={() => setEdit(row)}>
                  <Pencil size={15} aria-hidden />
                  {t('editProblem')}
                </button>
                <button
                  className="button"
                  type="button"
                  disabled={!row.root_cause.trim() || !row.workaround.trim()}
                  onClick={() => setClosing(row)}
                >
                  <Check size={15} aria-hidden />
                  {t('closeProblem')}
                </button>
              </div>
            )}
          </article>
        ))
      )}
      <More list={rows} />
      {rows.canRespond && edit && (
        <ProblemEditor
          service={service}
          problem={edit === 'new' ? undefined : edit}
          close={() => setEdit(undefined)}
        />
      )}
      {rows.canRespond && closing && <CloseProblem problem={closing} close={() => setClosing(undefined)} />}
    </section>
  )
}
