import { useEffect, useState } from 'react'
import { CheckCircle2, Play, ShieldCheck } from 'lucide-react'
import type { ChangeGate, ChangeResult, OpsChange } from '../../../packages/contracts/src/ops-changes.js'
import {
  environmentPattern,
  artifactPattern,
  changeOutcomes,
} from '../../../packages/contracts/src/ops-change-options.js'
import { failure } from './identity'
import { useLocale, useText } from './locale'
import { useCommand, useSite } from './work-context'
import { Problem, Submit } from './ui'
import { InputField, SelectField } from './service-common'
import { changeText } from './ops-change-text'

export function useChangeTime() {
  const { session } = useSite(),
    { locale } = useLocale()
  const format = new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeStyle: 'medium',
    timeZone: session.user.timezone,
  })
  return (value: string) => format.format(new Date(value))
}

export function ChangeError({ reason }: { reason: unknown }) {
  const t = useText(changeText)
  const { errors, code } = failure(reason)
  const first = errors?.[0]?.code
  const label =
    code === 'STALE_VERSION'
      ? 'changed'
      : first === 'WINDOW_OVERLAP' ||
          first === 'APPROVALS_INVALID' ||
          first === 'RUN_REUSED' ||
          first === 'EXPIRED'
        ? first
        : null
  return label ? (
    <p className="note warning" role="alert">
      {t(label)}
    </p>
  ) : (
    <Problem reason={reason} />
  )
}

type Props = { item: OpsChange; saved: (row: OpsChange) => Promise<void> }

export function ChangeGateForm({ item, saved }: Props) {
  const t = useText(changeText),
    { api } = useSite(),
    time = useChangeTime()
  const [environment, env] = useState(item.environment),
    [artifact, version] = useState(item.artifact_ref)
  const [gate, answer] = useState<ChangeGate>()
  const [checking, busy] = useState(false)
  const [run_id] = useState(() => crypto.randomUUID())
  const start = useCommand<OpsChange>(saved)
  const path = '/ops/changes/' + item.id
  const valid = environmentPattern.test(environment) && artifactPattern.test(artifact)
  const allowed =
    gate?.allowed &&
    gate.reason === 'APPROVED' &&
    gate.valid_until &&
    gate.version === item.version &&
    Date.parse(gate.valid_until) > Date.now()
  useEffect(() => {
    if (!gate?.allowed || !gate.valid_until) return
    const deadline = Date.parse(gate.valid_until)
    const timer = window.setInterval(() => {
      if (Date.now() >= deadline)
        answer({ allowed: false, reason: 'EXPIRED', version: gate.version, valid_until: null })
    }, 500)
    return () => window.clearInterval(timer)
  }, [gate])
  // A positive answer belongs to this exact request. Never seed the gate
  // from query history or retain an old answer after a failed network call.
  async function check() {
    if (!valid || checking || start.isPending) return
    busy(true)
    answer(undefined)
    start.reset()
    try {
      const params = new URLSearchParams({ environment, artifact_ref: artifact })
      const reply = await api.request<ChangeGate>(path + '/gate?' + params)
      if (reply.version !== item.version)
        answer({ allowed: false, reason: 'NOT_RESERVED', version: reply.version, valid_until: null })
      else if (reply.allowed && (!reply.valid_until || Date.parse(reply.valid_until) <= Date.now()))
        answer({ ...reply, allowed: false, reason: 'EXPIRED', valid_until: null })
      else answer(reply)
    } catch {
      answer({ allowed: false, reason: 'CHECK_FAILED', version: item.version, valid_until: null })
    } finally {
      busy(false)
    }
  }
  return (
    <section className="svc-group svc-stack">
      <h3>{t('gate')}</h3>
      <p className="small muted">{t('gateHint')}</p>
      <div className="grid-pair">
        <InputField
          label={t('environment')}
          value={environment}
          disabled={checking || start.isPending}
          maxLength={63}
          onChange={(next) => {
            env(next)
            answer(undefined)
          }}
        />
        <InputField
          label={t('artifact')}
          value={artifact}
          disabled={checking || start.isPending}
          maxLength={512}
          onChange={(next) => {
            version(next)
            answer(undefined)
          }}
        />
      </div>
      {gate && (
        <p role="status" className={'note ' + (allowed ? '' : 'warning')}>
          {gate.version !== item.version
            ? t('changed')
            : allowed && gate.valid_until
              ? t('authorizedUntil') + ' ' + time(gate.valid_until)
              : t(gate.reason)}
        </p>
      )}
      {start.isError && <ChangeError reason={start.error} />}
      <div className="svc-actions">
        <button
          type="button"
          className="button"
          onClick={() => void check()}
          disabled={!valid || checking || start.isPending}
          aria-busy={checking}
        >
          <ShieldCheck aria-hidden size={16} />
          {t('check')}
        </button>
        <button
          type="button"
          className="button primary"
          disabled={!allowed || checking || start.isPending}
          onClick={() => {
            answer(undefined)
            start.mutate({
              path: path + '/start',
              options: {
                method: 'POST',
                version: item.version,
                body: { environment, artifact_ref: artifact, run_id },
              },
            })
          }}
        >
          <Play aria-hidden size={16} />
          {t('execute')}
        </button>
      </div>
    </section>
  )
}

export function RunResult({ item, saved }: Props) {
  const t = useText(changeText)
  const [outcome, set] = useState<ChangeResult['outcome']>('VERIFIED')
  const [details, edit] = useState('')
  const result = useCommand<OpsChange>(saved)
  return (
    <form
      className="svc-group"
      onSubmit={(event) => {
        event.preventDefault()
        if (!details.trim() || !item.run_id || result.isPending) return
        const body: ChangeResult = { run_id: item.run_id, outcome, details: details.trim() }
        result.mutate({
          path: '/ops/changes/' + item.id + '/result',
          options: { method: 'POST', body, version: item.version },
        })
      }}
    >
      <SelectField
        label={t('result')}
        value={outcome}
        onChange={(v) => set(v === 'VERIFIED' ? 'VERIFIED' : 'ROLLED_BACK')}
        required
      >
        {changeOutcomes.map((k) => (
          <option key={k} value={k}>
            {t(k)}
          </option>
        ))}
      </SelectField>
      <label className="field">
        {t('details')}
        <textarea
          className="control"
          required
          maxLength={10000}
          value={details}
          onChange={(e) => edit(e.target.value)}
          rows={4}
        />
      </label>
      {result.isError && <ChangeError reason={result.error} />}
      <Submit busy={result.isPending} disabled={!details.trim()} icon={CheckCircle2}>
        {t('saveResult')}
      </Submit>
    </form>
  )
}
