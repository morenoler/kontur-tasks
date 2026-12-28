import { ordinaryStatus } from '../../../packages/contracts/src/ops-options.js'
import { useState } from 'react'
import type { ProjectDetail } from '../../../packages/contracts/src/types.js'
import type { ServicePortal } from '../../../packages/contracts/src/service.js'
import type { SlaPolicy, SlaEvent, SlaCalendar } from '../../../packages/contracts/src/service-queues.js'
import { slaMetrics, slaEvents } from '../../../packages/contracts/src/service-queue-options.js'
import { useCatalogLabel } from './project-context'
import { useLocale, useText } from './locale'
import { Dialog, Cancel, Submit } from './ui'
import { queueText, calendarErrors } from './queue-text'
import { eventKey, chosenEvent, policyIssue, formatBudget, nextPolicy, insertPolicy } from './queue-model'
import { NumberField, CheckField, replaced, SelectField, serviceChannels, toggled } from './service-common'

function Events({
  title,
  events,
  project,
  update,
}: {
  title: string
  events: SlaEvent[]
  project: ProjectDetail
  update: (value: SlaEvent[]) => void
}) {
  const t = useText(queueText)
  const label = useCatalogLabel()
  const selected = events.map(eventKey)
  const options = [
    ...slaEvents.map((value) => ({ value, label: t(value) })),
    ...project.statuses.filter(ordinaryStatus).map((status) => ({
      value: 'status.' + status.id,
      label: t('enter') + ' · ' + label(status),
    })),
  ]
  return (
    <fieldset className="svc-group">
      <legend>{title}</legend>
      <div className="svc-checks">
        {options.map((item) => (
          <CheckField
            key={item.value}
            label={item.label}
            checked={selected.includes(item.value)}
            onChange={() => update(toggled(selected, item.value).map(chosenEvent))}
          />
        ))}
      </div>
    </fieldset>
  )
}

type Props = {
  project: ProjectDetail
  portals: ServicePortal[]
  calendars: SlaCalendar[]
  policies: SlaPolicy[]
  index: number
  close: () => void
  apply: (value: SlaPolicy[]) => void
}
export function SlaPolicyEditor({ project, portals, calendars, policies, index, close, apply }: Props) {
  const t = useText(queueText)
  const errors = useText(calendarErrors)
  const { locale } = useLocale()
  const label = useCatalogLabel()
  const existing = policies[index]
  const fixed = !!existing && !Object.keys(existing.when).length
  const [value, setValue] = useState<SlaPolicy>(() => existing ?? nextPolicy(policies, 'FIRST_RESPONSE'))
  const { when } = value
  const update = (patch: Partial<SlaPolicy>) => setValue({ ...value, ...patch })
  function condition(key: keyof SlaPolicy['when'], value: string) {
    const next = { ...when }
    if (!value) delete next[key]
    else if (key === 'channel') next.channel = value as typeof next.channel
    else next[key] = value
    update({ when: next })
  }
  const services = portals.flatMap((portal) =>
    portal.services
      .filter((service) => service.project_id === project.id)
      .map((service) => ({ id: service.id, name: portal.name + ' · ' + service.name })),
  )
  const changed = existing ? replaced(policies, index, value) : insertPolicy(policies, value)
  const issue = policyIssue(changed, calendars)
  return (
    <Dialog size="wide" title={t(existing ? 'editPolicy' : 'newPolicy')} onClose={close}>
      <form
        className="dialog-form svc-form"
        onSubmit={(event) => {
          event.preventDefault()
          if (!issue) apply(changed)
        }}
      >
        <div className="grid-pair">
          <SelectField
            label={t('metric')}
            value={value.metric}
            disabled={!!existing}
            onChange={(v) => setValue(nextPolicy(policies, v as SlaPolicy['metric']))}
          >
            {slaMetrics.map((metric) => (
              <option key={metric} value={metric}>
                {t(metric)}
              </option>
            ))}
          </SelectField>
          <NumberField
            label={t('priorityOrder')}
            value={value.priority}
            min={1}
            onChange={(priority) => update({ priority })}
          />
          <SelectField
            label={t('targetCalendar')}
            value={value.calendar}
            onChange={(calendar) => update({ calendar })}
          >
            {calendars.map((c) => (
              <option key={c.code} value={c.code}>
                {c.name} · {c.code}
              </option>
            ))}
          </SelectField>
          <NumberField
            label={t('targetSeconds')}
            min={1}
            value={value.target_seconds}
            onChange={(target_seconds) => update({ target_seconds })}
            hint={
              Number.isFinite(value.target_seconds) ? formatBudget(value.target_seconds, locale) : undefined
            }
          />
        </div>
        {fixed ? (
          <p className="muted">{t('effective')}</p>
        ) : (
          <fieldset className="svc-group">
            <legend>{t('conditions')}</legend>
            <div className="grid-pair">
              <SelectField
                label={t('priority')}
                value={when.priority_id ?? ''}
                onChange={(v) => condition('priority_id', v)}
              >
                <option value="">{t('any')}</option>
                {project.priorities.map((p) => (
                  <option key={p.id} value={p.id}>
                    {label(p)}
                  </option>
                ))}
              </SelectField>
              <SelectField
                label={t('source')}
                value={when.channel ?? ''}
                onChange={(v) => condition('channel', v)}
              >
                <option value="">{t('any')}</option>
                {serviceChannels.map((c) => (
                  <option key={c} value={c}>
                    {t(c)}
                  </option>
                ))}
              </SelectField>
            </div>
            <SelectField
              label={t('type')}
              value={when.request_type_id ?? ''}
              onChange={(v) => condition('request_type_id', v)}
            >
              <option value="">{t('any')}</option>
              {when.request_type_id && !services.some((s) => s.id === when.request_type_id) && (
                <option disabled value={when.request_type_id}>
                  {t('missingOption')}
                </option>
              )}
              {services.map((service) => (
                <option key={service.id} value={service.id}>
                  {service.name}
                </option>
              ))}
            </SelectField>
          </fieldset>
        )}
        <Events
          title={t('startEvents')}
          events={value.start}
          project={project}
          update={(start) => update({ start })}
        />
        <fieldset className="svc-group">
          <legend>{t('pauseStatuses')}</legend>
          <div className="svc-checks">
            {project.statuses.filter(ordinaryStatus).map((row) => (
              <CheckField
                key={row.id}
                label={label(row)}
                checked={value.pause_status_ids.includes(row.id)}
                onChange={() => update({ pause_status_ids: toggled(value.pause_status_ids, row.id) })}
              />
            ))}
          </div>
        </fieldset>
        <Events
          title={t('finishEvents')}
          events={value.finish}
          project={project}
          update={(finish) => update({ finish })}
        />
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
