import { useState } from 'react'
import { Link } from 'react-router-dom'
import type {
  OpsService,
  OpsServiceInput,
  ServiceCriticality,
} from '../../../packages/contracts/src/ops-services.js'
import { serviceCriticality, defaultEscalation } from '../../../packages/contracts/src/ops-options.js'
import { useFeature } from './features'
import { opsText } from './ops-text'
import { delayIssue } from './ops-model'
import { useProjects } from './project-context'
import { common, useText } from './locale'
import { useInvalidate, useCommand, usePages, useSite } from './work-context'
import { CheckField, InputField, NumberField, SelectField, toggled } from './service-common'
import { Dialog, Cancel, Submit, Problem, More } from './ui'

type Option = { id: string; name: string }

export function ResponderSelect({
  projectId,
  teamId,
  label,
  value,
  change,
}: {
  projectId: string
  teamId?: string
  label: string
  value: string
  change: (value: string) => void
}) {
  const t = useText(opsText)
  const enabled = teamId !== ''
  const choices = usePages<Option>(
    '/ops/responders?limit=100&project_id=' + projectId + (teamId ? '&team_id=' + teamId : ''),
    enabled,
  )
  const hint = !enabled
    ? t('chooseTeam')
    : choices.isSuccess && !choices.items.length
      ? t(teamId ? 'noBackup' : 'noResponders')
      : undefined
  return (
    <div className="svc-stack">
      <SelectField
        label={label}
        required
        value={value}
        onChange={change}
        hint={hint}
        disabled={!enabled || !choices.isSuccess}
      >
        <option value="">{t('pick')}</option>
        {choices.isSuccess &&
          choices.items.map((row) => (
            <option key={row.id} value={row.id}>
              {row.name}
            </option>
          ))}
      </SelectField>
      {enabled &&
        (choices.isError ? (
          <Problem reason={choices.error} retry={() => void choices.refetch()} />
        ) : (
          <More list={choices} />
        ))}
    </div>
  )
}

type Props = { projectId: string; service?: OpsService; close: () => void; select: (id: string) => void }
export function OpsServiceEditor({ projectId, service, close, select }: Props) {
  const t = useText(opsText),
    base = useText(common)
  const refresh = useInvalidate()
  const { notify, path } = useSite()
  const goals = useFeature('GOALS')
  const projects = useProjects()
  const teams = usePages<Option>('/teams?limit=100', goals)
  const services = usePages<OpsService>('/ops/services?limit=100')
  const candidates = services.items.filter((row) => row.id !== service?.id)
  const [name, setName] = useState(service?.name ?? '')
  const [level, setLevel] = useState<ServiceCriticality>(service?.criticality ?? 'MEDIUM')
  const [team, setTeam] = useState(service?.team_id ?? '')
  const [owner, setOwner] = useState(service?.owner_id ?? '')
  const [backup, setBackup] = useState(service?.escalation.backup_id ?? '')
  const [first, setFirst] = useState<number>(
    service?.escalation.backup_after_seconds ?? defaultEscalation.backup_after_seconds,
  )
  const [second, setSecond] = useState<number>(
    service?.escalation.owner_after_seconds ?? defaultEscalation.owner_after_seconds,
  )
  const [dependencies, setDependencies] = useState(service?.dependency_ids ?? [])
  const badDelay = delayIssue(first, second)
  const save = useCommand<OpsService>(async (row) => {
    await refresh('/ops/services')
    close()
    select(row.id)
    notify(t('saved'))
  })
  const ready = !!(
    name.trim() &&
    team &&
    owner &&
    backup &&
    !badDelay &&
    dependencies.length <= 500 &&
    (goals || service?.team_id === team)
  )
  return (
    <Dialog
      size="wide"
      title={t(service ? 'editService' : 'addService')}
      onClose={close}
      busy={save.isPending}
    >
      <form
        className="dialog-form svc-form"
        onSubmit={(event) => {
          event.preventDefault()
          if (!ready || save.isPending) return
          const body: OpsServiceInput = {
            project_id: projectId,
            name: name.trim(),
            criticality: level,
            owner_id: owner,
            team_id: team,
            dependency_ids: dependencies,
            escalation: { backup_id: backup, backup_after_seconds: first, owner_after_seconds: second },
          }
          save.mutate({
            path: '/ops/services' + (service ? '/' + service.id : ''),
            options: { method: service ? 'PUT' : 'POST', version: service?.version, body },
          })
        }}
      >
        <div className="svc-grid">
          <InputField label={t('name')} value={name} onChange={setName} required maxLength={160} focus />
          <SelectField
            label={t('criticality')}
            value={level}
            onChange={(v) => setLevel(v as ServiceCriticality)}
            required
          >
            {serviceCriticality.map((code) => (
              <option key={code} value={code}>
                {t(code)}
              </option>
            ))}
          </SelectField>
          <ResponderSelect projectId={projectId} label={t('owner')} value={owner} change={setOwner} />
          <div className="svc-stack">
            <SelectField
              label={t('team')}
              disabled={!goals}
              required
              value={team}
              onChange={(id) => {
                setTeam(id)
                setBackup('')
              }}
              hint={
                !goals ? t('needGoals') : teams.isSuccess && !teams.items.length ? t('noTeam') : undefined
              }
            >
              <option value="">{t('pick')}</option>
              {service && (!goals || !teams.items.some((row) => row.id === service.team_id)) && (
                <option value={service.team_id}>{service.team_name}</option>
              )}
              {goals &&
                teams.isSuccess &&
                teams.items.map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.name}
                  </option>
                ))}
            </SelectField>
            {goals &&
              (teams.isError ? (
                <Problem reason={teams.error} retry={() => void teams.refetch()} />
              ) : (
                <More list={teams} />
              ))}
            {goals && teams.isSuccess && !teams.items.length && (
              <Link className="svc-link" to={path('/teams')}>
                {t('teams')}
              </Link>
            )}
          </div>
        </div>
        <fieldset className="svc-group">
          <legend>{t('escalation')}</legend>
          <p className="field-hint">{t('escalateHint')}</p>
          <ResponderSelect
            projectId={projectId}
            teamId={team}
            label={t('standby')}
            value={backup}
            change={setBackup}
          />
          <div className="svc-line">
            <NumberField label={t('timeBackup')} value={first} min={1} onChange={setFirst} />
            <NumberField label={t('timeOwner')} value={second} min={1} onChange={setSecond} />
          </div>
          {badDelay && (
            <p role="alert" className="ops-warning">
              {t('badDelay')}
            </p>
          )}
        </fieldset>
        <fieldset className="svc-group">
          <legend>
            {t('dependencies')} · {dependencies.length}/500
          </legend>
          {services.isError ? (
            <Problem reason={services.error} retry={() => void services.refetch()} />
          ) : (
            <>
              {services.isSuccess && !candidates.length && (
                <p className="field-hint">{t('noDependencies')}</p>
              )}
              <div className="svc-checks">
                {candidates.map((row) => {
                  const key = projects.items.find((p) => p.id === row.project_id)?.key
                  const selected = dependencies.includes(row.id)
                  return (
                    <CheckField
                      key={row.id}
                      checked={selected}
                      label={(key ? key + ' · ' : '') + row.name}
                      disabled={!selected && dependencies.length >= 500}
                      onChange={() => setDependencies(toggled(dependencies, row.id))}
                    />
                  )
                })}
              </div>
              <More list={services} />
            </>
          )}
        </fieldset>
        {save.isError && <Problem reason={save.error} />}
        <footer className="dialog-actions">
          <Cancel onClick={close} disabled={save.isPending} />
          <Submit busy={save.isPending} disabled={!ready}>
            {base('save')}
          </Submit>
        </footer>
      </form>
    </Dialog>
  )
}
