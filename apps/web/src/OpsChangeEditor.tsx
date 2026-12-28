import { useState } from 'react'
import { Send } from 'lucide-react'
import type { OpsChange, ChangeParameters, NewChange } from '../../../packages/contracts/src/ops-changes.js'
import {
  changeRisks,
  environmentPattern,
  artifactPattern,
  requiredApprovals,
} from '../../../packages/contracts/src/ops-change-options.js'
import type { OpsService } from '../../../packages/contracts/src/ops-services.js'
import type { Person } from '../../../packages/contracts/src/types.js'
import { useText } from './locale'
import { useSite, usePages, useCommand } from './work-context'
import { Dialog, Cancel, Submit, Problem, More } from './ui'
import { InputField, SelectField } from './service-common'
import { OpsDateField, useWallTime } from './OpsDateField'
import { opsText } from './ops-text'
import { changeText } from './ops-change-text'

type Props = {
  service: OpsService
  original?: OpsChange
  close: () => void
  saved: (value: OpsChange) => Promise<void>
}
function nearHour(ahead: number) {
  const instant = new Date()
  instant.setUTCSeconds(0, 0)
  instant.setUTCMinutes(instant.getUTCMinutes() + ahead)
  return instant.toISOString()
}

export function OpsChangeEditor({ service, original, close, saved }: Props) {
  const t = useText(changeText),
    ops = useText(opsText)
  const {
    session: { user },
    notify,
  } = useSite()
  const [summary, rename] = useState(original?.summary ?? '')
  const [selected, change] = useState(service.id)
  const [risk, setRisk] = useState<ChangeParameters['risk']>(original?.risk ?? 'MEDIUM')
  const [environment, env] = useState(original?.environment ?? 'prod')
  const [artifact, setArtifact] = useState(original?.artifact_ref ?? '')
  const [verification, verify] = useState(original?.verification_plan ?? '')
  const [rollback, rollbackTo] = useState(original?.rollback_plan ?? '')
  const [first, chooseFirst] = useState(original?.voters[0]?.user_id ?? '')
  const [second, chooseSecond] = useState(original?.voters[1]?.user_id ?? '')
  const begin = useWallTime(user.timezone, original?.start_at ?? nearHour(15)),
    end = useWallTime(user.timezone, original?.end_at ?? nearHour(75))
  const services = usePages<OpsService>(
    '/ops/services?project_id=' + service.project_id + '&limit=100',
    !!original,
  )
  const choices = usePages<Person>('/ops/responders?project_id=' + service.project_id + '&limit=100')
  const candidates = choices.items.filter((row) => row.id !== user.id)
  const high = requiredApprovals(risk) === 2
  const approver_ids = high ? [first, second] : [first]
  const validReview =
    choices.isSuccess &&
    new Set(approver_ids).size === approver_ids.length &&
    approver_ids.every((id) => candidates.some((v) => v.id === id))
  const validTime = begin.utc && end.utc && begin.utc < end.utc
  const valid =
    !!summary.trim() &&
    !!verification.trim() &&
    !!rollback.trim() &&
    !!validTime &&
    validReview &&
    environmentPattern.test(environment) &&
    artifactPattern.test(artifact)
  const save = useCommand<OpsChange>(async (result) => {
    await saved(result)
    notify(t('systemReady'))
  })
  function approver(label: string, value: string, pick: (v: string) => void, exclude: string) {
    return (
      <SelectField label={label} value={value} onChange={pick} required disabled={!choices.isSuccess}>
        <option value="">{ops('pick')}</option>
        {value && !candidates.some((c) => c.id === value) && (
          <option disabled value={value}>
            {t('missing')}
          </option>
        )}
        {candidates.map((c) => (
          <option key={c.id} value={c.id} disabled={c.id === exclude}>
            {c.name}
          </option>
        ))}
      </SelectField>
    )
  }
  return (
    <Dialog size="wide" title={t(original ? 'edit' : 'new')} onClose={close} busy={save.isPending}>
      <form
        className="dialog-form svc-form"
        onSubmit={(event) => {
          event.preventDefault()
          if (!valid || !begin.utc || !end.utc || save.isPending) return
          const params: ChangeParameters = {
            service_id: selected,
            environment,
            risk,
            artifact_ref: artifact,
            start_at: begin.utc,
            end_at: end.utc,
            verification_plan: verification.trim(),
            rollback_plan: rollback.trim(),
            approver_ids,
          }
          if (original)
            save.mutate({
              path: '/ops/changes/' + original.id,
              options: { method: 'PATCH', version: original.version, body: params },
            })
          else
            save.mutate({
              path: '/ops/changes',
              options: { method: 'POST', body: { ...params, summary: summary.trim() } satisfies NewChange },
            })
        }}
      >
        {original ? (
          <>
            <p className="note warning">{t('resetHint')}</p>
            <SelectField label={ops('service')} value={selected} onChange={change} required>
              {!services.items.some((s) => s.id === service.id) && (
                <option value={service.id}>{service.name}</option>
              )}
              {services.items
                .filter((s) => s.can_respond)
                .map((s) => (
                  <option value={s.id} key={s.id}>
                    {s.name}
                  </option>
                ))}
            </SelectField>
            {services.isError ? <Problem reason={services.error} /> : <More list={services} />}
          </>
        ) : (
          <>
            <span className="small muted">
              {ops('service')} · {service.name}
            </span>
            <InputField
              label={t('summary')}
              value={summary}
              onChange={rename}
              focus
              required
              maxLength={255}
            />
          </>
        )}
        <div className="grid-pair">
          <InputField
            label={t('environment')}
            value={environment}
            onChange={env}
            required
            maxLength={63}
            placeholder="prod"
            hint={!environmentPattern.test(environment) ? t('environmentHint') : undefined}
          />
          <InputField
            label={t('artifact')}
            value={artifact}
            onChange={setArtifact}
            required
            maxLength={512}
            placeholder="orders:2.1.3"
            hint={!artifactPattern.test(artifact) ? t('artifactHint') : undefined}
          />
        </div>
        <fieldset className="svc-group">
          <legend>
            {t('window')} · {user.timezone}
          </legend>
          <div className="grid-pair">
            <OpsDateField field={begin} label={t('start')} />
            <OpsDateField field={end} label={t('end')} />
          </div>
          {begin.utc && end.utc && !validTime ? (
            <p className="field-error" role="alert">
              {t('invalidPeriod')}
            </p>
          ) : (
            <p className="field-hint">{t('limit')}</p>
          )}
        </fieldset>
        <div className="grid-pair">
          <label className="field">
            {t('checkPlan')}
            <textarea
              className="control"
              required
              rows={4}
              maxLength={10000}
              value={verification}
              onChange={(e) => verify(e.target.value)}
            />
          </label>
          <label className="field">
            {t('rollbackPlan')}
            <textarea
              className="control"
              required
              rows={4}
              maxLength={10000}
              value={rollback}
              onChange={(e) => rollbackTo(e.target.value)}
            />
          </label>
        </div>
        <SelectField
          label={t('risk')}
          value={risk}
          onChange={(v) => setRisk(changeRisks.find((r) => r === v) ?? risk)}
          required
        >
          {changeRisks.map((k) => (
            <option key={k} value={k}>
              {t(k)}
            </option>
          ))}
        </SelectField>
        <p className="field-hint">{t(high ? 'two' : 'one')}</p>
        <div className="grid-pair">
          {approver(t('voter'), first, chooseFirst, high ? second : '')}
          {high && approver(t('second'), second, chooseSecond, first)}
        </div>
        {choices.isError ? (
          <Problem reason={choices.error} retry={() => void choices.refetch()} />
        ) : (
          <More list={choices} />
        )}
        {choices.isSuccess && !choices.hasNextPage && candidates.length < approver_ids.length && (
          <p role="status" className="note warning">
            {ops('noResponders')}
          </p>
        )}
        {save.isError && <Problem reason={save.error} />}
        <footer className="dialog-actions">
          <Cancel onClick={close} disabled={save.isPending} />
          <Submit busy={save.isPending} disabled={!valid} icon={Send}>
            {t(original ? 'reset' : 'submit')}
          </Submit>
        </footer>
      </form>
    </Dialog>
  )
}
