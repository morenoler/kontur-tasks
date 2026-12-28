import { useState } from 'react'
import { Power, Save, ShieldCheck, RefreshCw } from 'lucide-react'
import type { Project } from '../../../packages/contracts/src/types.js'
import type { AiPolicy, AiSettings, AiSettingsInput } from '../../../packages/contracts/src/ai-settings.js'
import type { AiReport } from '../../../packages/contracts/src/ai-sessions.js'
import { aiFields, aiCommands } from '../../../packages/contracts/src/ai-options.js'
import { useText, useLocale } from './locale'
import { decimalText } from './display-format'
import { DayStamp } from './DayStamp'
import { usePages, useRefreshAccess, useCommand, useSite } from './work-context'
import { InputField, NumberField, SelectField, CheckField, toggled, useServiceQuery } from './service-common'
import { Loading } from './frame'
import { Problem, Submit, More } from './ui'
import { aiText } from './ai-text'
import { aiAdminText } from './ai-admin-text'
import { aiLabels } from './ai-model'

const route = '/organization/ai'
const blank: AiPolicy = {
  provider: 'OLLAMA',
  model: '',
  project_ids: [],
  field_types: [],
  allowed_actions: [],
  daily_requests: 50,
  max_output_tokens: 2048,
  max_actions: 5,
  monthly_dialogs: 0,
  retention_hours: 24,
  allow_restricted: false,
  pricing: { currency: 'RUB', input_per_million: 0, output_per_million: 0 },
}

function Usage() {
  const { locale } = useLocale()
  const t = useText(aiAdminText)
  const label = useText(aiText)
  const report = useServiceQuery<AiReport>(route + '/usage')
  if (report.isError) return <Problem reason={report.error} retry={() => void report.refetch()} />
  if (!report.data) return <Loading />
  const { data, monthly_dialogs, daily_requests } = report.data
  return (
    <section className="svc-panel svc-stack">
      <div className="svc-between">
        <h2>{t('usage')}</h2>
        <button
          type="button"
          className="button compact"
          disabled={report.isFetching}
          onClick={() => void report.refetch()}
        >
          <RefreshCw size={14} aria-hidden />
          {label('refresh')}
        </button>
      </div>
      <div className="ai-counts">
        <span>
          {t('used')} <strong>{daily_requests.toLocaleString(locale)}</strong>
        </span>
        <span>
          {t('usedDialogs')} <strong>{monthly_dialogs.toLocaleString(locale)}</strong>
        </span>
      </div>
      {data.length ? (
        <div className="ai-ledger" tabIndex={0} role="region" aria-label={t('usage')}>
          <table>
            <thead>
              <tr>
                {(['day', 'model', 'req', 'paid', 'in', 'out', 'amount'] as const).map((k) => (
                  <th scope="col" key={k}>
                    {t(k)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.map((row) => (
                <tr key={row.day + '/' + row.model + '/' + row.currency}>
                  <th scope="row">
                    <DayStamp day={row.day} />
                  </th>
                  <td>{row.model}</td>
                  <td>{row.requests.toLocaleString(locale)}</td>
                  <td>{row.metered.toLocaleString(locale)}</td>
                  <td>{row.input_tokens.toLocaleString(locale)}</td>
                  <td>{row.output_tokens.toLocaleString(locale)}</td>
                  <td>
                    {decimalText(row.cost, locale)} {row.currency}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="small muted">{t('emptyUsage')}</p>
      )}
    </section>
  )
}

function SettingsForm({ settings }: { settings: AiSettings }) {
  const t = useText(aiAdminText)
  const label = useText(aiText)
  const refresh = useRefreshAccess()
  const { notify } = useSite()
  const projects = usePages<Project>('/projects?limit=100', settings.models.length > 0)
  const [policy, set] = useState(settings.policy ?? blank)
  const change = (patch: Partial<AiPolicy>) => set((old) => ({ ...old, ...patch }))
  const pricing = (patch: Partial<AiPolicy['pricing']>) =>
    change({ pricing: { ...policy.pricing, ...patch } })
  const save = useCommand<AiSettings>(async () => {
    await refresh()
    notify(t('updated'))
  })
  const selected = settings.models.some((m) => m.model === policy.model)
  const valid =
    selected &&
    !!policy.project_ids.length &&
    !!policy.field_types.length &&
    /^[A-Z]{3}$/.test(policy.pricing.currency)
  function submit(body: AiSettingsInput) {
    if (!save.isPending)
      save.mutate({ path: route, options: { method: 'PUT', body, version: settings.version } })
  }
  return (
    <section className="svc-panel svc-stack">
      <header className="svc-between">
        <div className="svc-actions">
          <ShieldCheck aria-hidden size={18} />
          <h2>{t('profile')}</h2>
          <span className="ai-badge">{t(settings.available ? 'configured' : 'paused')}</span>
        </div>
        {settings.enabled && (
          <button
            className="button danger"
            type="button"
            disabled={save.isPending}
            onClick={() => submit({ enabled: false })}
          >
            <Power aria-hidden size={15} />
            {t('stop')}
          </button>
        )}
      </header>
      {settings.enabled && !settings.available && <p className="note warning">{t('changed')}</p>}
      {settings.enabled && !settings.policy && <p className="note warning">{t('readUnavailable')}</p>}
      {settings.models.length === 0 ? (
        <p className="note">{t('empty')}</p>
      ) : (
        <form
          className="svc-stack"
          onSubmit={(e) => {
            e.preventDefault()
            if (valid) submit({ enabled: true, policy })
          }}
        >
          <p className="small muted">{t('help')}</p>
          <SelectField
            label={t('model')}
            value={selected ? policy.model : ''}
            onChange={(model) => change({ model })}
            required
          >
            <option value="">{t('choose')}</option>
            {settings.models.map((m) => (
              <option key={m.model} value={m.model}>
                Ollama · {m.model}
              </option>
            ))}
          </SelectField>
          <fieldset className="svc-group">
            <legend>
              {t('projects')} · {policy.project_ids.length}
            </legend>
            {projects.isError ? (
              <Problem reason={projects.error} retry={() => void projects.refetch()} />
            ) : projects.isPending ? (
              <Loading />
            ) : (
              <div className="svc-checks">
                {projects.items.map((p) => (
                  <CheckField
                    key={p.id}
                    label={p.key + ' · ' + p.name}
                    checked={policy.project_ids.includes(p.id)}
                    onChange={() => change({ project_ids: toggled(policy.project_ids, p.id) })}
                  />
                ))}
              </div>
            )}
            <More list={projects} />
          </fieldset>
          <fieldset className="svc-group">
            <legend>{t('fields')}</legend>
            <div className="svc-checks">
              {aiFields.map((field) => (
                <CheckField
                  key={field}
                  label={label(aiLabels[field])}
                  checked={policy.field_types.includes(field)}
                  onChange={() => change({ field_types: toggled(policy.field_types, field) })}
                />
              ))}
            </div>
            <div>
              <CheckField
                label={t('limited')}
                checked={policy.allow_restricted}
                onChange={(allow_restricted) => change({ allow_restricted })}
              />
              <p className="small muted">{t('limitedHint')}</p>
            </div>
          </fieldset>
          <fieldset className="svc-group">
            <legend>{t('commands')}</legend>
            <div className="svc-checks">
              {aiCommands.map((k) => (
                <CheckField
                  key={k}
                  label={label(k)}
                  checked={policy.allowed_actions.includes(k)}
                  onChange={() => change({ allowed_actions: toggled(policy.allowed_actions, k) })}
                />
              ))}
            </div>
          </fieldset>
          <fieldset className="svc-group">
            <legend>{t('budget')}</legend>
            <div className="ai-limits">
              <NumberField
                label={t('daily')}
                value={policy.daily_requests}
                min={1}
                max={100000}
                onChange={(daily_requests) => change({ daily_requests })}
              />
              <NumberField
                label={t('tokens')}
                value={policy.max_output_tokens}
                min={128}
                max={16384}
                onChange={(max_output_tokens) => change({ max_output_tokens })}
              />
              <NumberField
                label={t('actions')}
                value={policy.max_actions}
                min={1}
                max={25}
                onChange={(max_actions) => change({ max_actions })}
              />
              <NumberField
                label={t('retention')}
                value={policy.retention_hours}
                min={1}
                max={720}
                onChange={(retention_hours) => change({ retention_hours })}
              />
              <NumberField
                label={t('dialogs')}
                value={policy.monthly_dialogs}
                min={0}
                max={1000000}
                onChange={(monthly_dialogs) => change({ monthly_dialogs })}
              />
            </div>
            <p className="small muted">{t('dialogHint')}</p>
          </fieldset>
          <fieldset className="svc-group">
            <legend>{t('cost')}</legend>
            <div className="ai-limits">
              <InputField
                label={t('currency')}
                value={policy.pricing.currency}
                required
                maxLength={3}
                onChange={(currency) => pricing({ currency: currency.toUpperCase() })}
              />
              <NumberField
                label={t('in')}
                value={policy.pricing.input_per_million}
                min={0}
                max={100000000}
                onChange={(input_per_million) => pricing({ input_per_million })}
              />
              <NumberField
                label={t('out')}
                value={policy.pricing.output_per_million}
                min={0}
                max={100000000}
                onChange={(output_per_million) => pricing({ output_per_million })}
              />
            </div>
            <p className="small muted">{t('zero')}</p>
          </fieldset>
          {settings.enabled && <p className="note warning">{t('disclosure')}</p>}
          <div className="svc-actions">
            <Submit icon={Save} busy={save.isPending} disabled={!valid}>
              {t(settings.available ? 'save' : 'confirm')}
            </Submit>
            {!valid && <span className="small muted">{t('selection')}</span>}
          </div>
        </form>
      )}
      {save.isError && <Problem reason={save.error} retry={() => void refresh()} />}
    </section>
  )
}

export default function AiAdmin() {
  const config = useServiceQuery<AiSettings>(route)
  if (config.isError) return <Problem reason={config.error} retry={() => void config.refetch()} />
  if (!config.data) return <Loading />
  return (
    <>
      <SettingsForm settings={config.data} key={config.data.version} />
      <Usage />
    </>
  )
}
