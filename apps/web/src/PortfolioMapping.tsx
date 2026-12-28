import { useState } from 'react'
import type { WorkFile, WorkAnalysis, WorkImport } from '../../../packages/contracts/src/portfolio-work.js'
import type { BatchPage } from '../../../packages/contracts/src/batches.js'
import { BatchReview } from './BatchReview'
import { useText } from './locale'
import { useCatalogLabel } from './project-context'
import { workText } from './portfolio-import-text'
import { CheckField, SelectField } from './service-common'
import { Dialog, Problem, Submit, requireConfirmation } from './ui'
import { useCommand } from './work-context'

type Values = ReadonlyMap<string, string>
function choose(values: Values, external: string, id: string) {
  return new Map(values).set(external, id)
}
export default function PortfolioMapping({
  input,
  info,
  back,
  close,
}: {
  input: WorkFile
  info: WorkAnalysis
  back: () => void
  close: () => void
}) {
  const t = useText(workText)
  const name = useCatalogLabel()
  const [team, setTeam] = useState<Values>(new Map())
  const [state, setState] = useState<Values>(new Map())
  const [resolution, setResolution] = useState<Values>(new Map())
  const [update_existing, update] = useState(false)
  const [type_id, setType] = useState(info.target_types.find((x) => x.level === 1)?.id ?? '')
  const [plan, show] = useState<BatchPage>()
  const preview = useCommand<BatchPage>(show)
  const done = (external: string) =>
    info.target_statuses.some((s) => s.id === state.get(external) && s.category === 'DONE')
  const teams = info.teams.map((external) => ({ external, target_id: team.get(external) ?? '' }))
  const statuses = info.statuses.map((external) => ({
    external,
    target_id: state.get(external) ?? '',
    ...(done(external) && resolution.get(external) ? { resolution_id: resolution.get(external) } : {}),
  }))
  const ready =
    !!type_id &&
    teams.every((m) => m.target_id) &&
    statuses.every((m) => m.target_id && (!done(m.external) || m.resolution_id))
  if (plan) {
    const names: Record<string, string> = {}
    for (const item of [
      ...info.target_types,
      ...info.target_statuses,
      ...info.priorities,
      ...info.resolutions,
    ])
      names[item.id] = name(item)
    for (const item of info.target_teams) names[item.id] = item.name
    return <BatchReview plan={plan} close={close} back={() => show(undefined)} names={names} />
  }
  return (
    <Dialog size="wide" title={t('map')} onClose={close} busy={preview.isPending}>
      <form
        className="dialog-form svc-form"
        onKeyDown={requireConfirmation}
        onSubmit={(event) => {
          event.preventDefault()
          if (!ready || preview.isPending) return
          const body: WorkImport = { ...input, type_id, teams, statuses, update_existing }
          preview.mutate({ path: '/portfolio/imports/preview', options: { method: 'POST', body } })
        }}
      >
        <div className="svc-between">
          <b>
            {input.source === 'JIRA' ? 'Jira' : 'Azure DevOps'} · {input.origin}
          </b>
          <span>
            {t('rows')} · {info.count}
          </span>
        </div>
        <SelectField label={t('type')} value={type_id} required onChange={setType}>
          <option value="">{t('choose')}</option>
          {info.target_types.map((item) => (
            <option key={item.id} value={item.id}>
              {name(item)}
            </option>
          ))}
        </SelectField>
        <fieldset className="svc-group">
          <legend>{t('teams')}</legend>
          {!info.target_teams.length && <p className="note">{t('missingTeam')}</p>}
          {info.teams.map((external) => (
            <SelectField
              key={external}
              label={t('team') + ' · ' + external}
              value={team.get(external) ?? ''}
              required
              onChange={(id) => setTeam(choose(team, external, id))}
            >
              <option value="">{t('choose')}</option>
              {info.target_teams.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </SelectField>
          ))}
        </fieldset>
        <fieldset className="svc-group">
          <legend>{t('statuses')}</legend>
          {info.statuses.map((external) => (
            <div key={external} className="svc-line">
              <SelectField
                label={t('status') + ' · ' + external}
                value={state.get(external) ?? ''}
                required
                onChange={(id) => {
                  setState(choose(state, external, id))
                  setResolution(choose(resolution, external, ''))
                }}
              >
                <option value="">{t('choose')}</option>
                {info.target_statuses.map((m) => (
                  <option key={m.id} value={m.id}>
                    {name(m)}
                  </option>
                ))}
              </SelectField>
              {done(external) && (
                <SelectField
                  label={t('resolution') + ' · ' + external}
                  value={resolution.get(external) ?? ''}
                  required
                  onChange={(id) => setResolution(choose(resolution, external, id))}
                >
                  <option value="">{t('choose')}</option>
                  {info.resolutions.map((m) => (
                    <option key={m.id} value={m.id}>
                      {name(m)}
                    </option>
                  ))}
                </SelectField>
              )}
            </div>
          ))}
          <small className="muted">{t('workflow')}</small>
        </fieldset>
        <div>
          <CheckField label={t('update')} checked={update_existing} onChange={update} />
          <p className="small muted">{t('keepHint')}</p>
        </div>
        {preview.isError && <Problem reason={preview.error} />}
        <div className="dialog-actions">
          <button className="button" type="button" disabled={preview.isPending} onClick={back}>
            {t('back')}
          </button>
          <Submit busy={preview.isPending} disabled={!ready}>
            {t('preview')}
          </Submit>
        </div>
      </form>
    </Dialog>
  )
}
