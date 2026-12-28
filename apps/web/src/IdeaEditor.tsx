import { useState, type FormEvent } from 'react'
import type { DiscoveryConfig, IdeaField } from '../../../packages/contracts/src/discovery.js'
import type { Idea } from '../../../packages/contracts/src/ideas.js'
import { impacts } from '../../../packages/contracts/src/discovery-options.js'
import { useText, useLocale } from './locale'
import { failure } from './identity'
import { useCommand, useSite } from './work-context'
import { InputField, SelectField } from './service-common'
import { Dialog, Cancel, Submit } from './ui'
import {
  Conflict,
  Decimal,
  MemberChoice,
  Paragraph,
  ProgressOptions,
  SaveProblem,
  useDiscoveryRefresh,
} from './DiscoveryControls'
import { discoveryText } from './discovery-text'
import { feedbackText } from './feedback-text'
import { signalPath } from './feedback-model'
import { blankIdea, ideaBody, ideaChanges, ideaPath, ideasPath, type IdeaDraft } from './discovery-model'

function CustomField({
  field,
  value,
  onChange,
}: {
  field: IdeaField
  value: string
  onChange: (value: string) => void
}) {
  const t = useText(discoveryText)
  const props = { label: field.name, value, required: field.required, onChange }
  if (field.kind === 'NUMBER')
    return <Decimal {...props} min={-Number.MAX_VALUE} max={Number.MAX_VALUE} step="any" />
  if (field.kind === 'TEXT' || field.kind === 'DATE')
    return <InputField {...props} type={field.kind === 'DATE' ? 'date' : 'text'} maxLength={4000} />
  return (
    <SelectField {...props}>
      <option value="">{t('choose')}</option>
      {field.kind === 'BOOLEAN' ? (
        <>
          <option value="true">{t('yes')}</option>
          <option value="false">{t('no')}</option>
        </>
      ) : (
        field.options.map((item) => (
          <option key={item} value={item}>
            {item}
          </option>
        ))
      )}
    </SelectField>
  )
}

const names = {
  title: 'title',
  type_id: 'type',
  owner_id: 'owner',
  problem: 'problem',
  hypothesis: 'hypothesis',
  expected_effect: 'expected_effect',
  metric: 'metric',
  target: 'target',
  reach: 'reach',
  impact: 'effect',
  confidence_pct: 'confidence',
  effort: 'effort',
  rank_value: 'rank',
  start_date: 'start',
  end_date: 'end',
  mode: 'mode',
  level: 'level',
  fields: 'additional',
} as const
function Compare({ current, draft, config }: { current: Idea; draft: IdeaDraft; config: DiscoveryConfig }) {
  const t = useText(discoveryText)
  const latest = blankIdea(config, '', current)
  const keys = (Object.keys(names) as (keyof IdeaDraft)[]).filter(
    (k) => JSON.stringify(draft[k]) !== JSON.stringify(latest[k]),
  )
  function show(k: keyof IdeaDraft, value: IdeaDraft) {
    if (k === 'type_id') return config.types.find((type) => type.id === value.type_id)?.name
    if (k === 'fields')
      return config.fields.map((f) => f.name + ' — ' + (value.fields[f.key] || '—')).join(' · ')
    if (k === 'owner_id' && value.owner_id === current.owner_id) return current.owner?.name ?? '—'
    return value[k] || '—'
  }
  return (
    <div className="idea-compare">
      <strong>{t('field')}</strong>
      <strong>{t('fresh')}</strong>
      <strong>{t('draft')}</strong>
      {keys.map((k) => (
        <div key={k}>
          <span>{t(names[k])}</span>
          <span>{show(k, latest)}</span>
          <span>{show(k, draft)}</span>
        </div>
      ))}
    </div>
  )
}

export default function IdeaEditor({
  config,
  original,
  signalId,
  close,
  saved,
}: {
  config: DiscoveryConfig
  original?: Idea
  signalId?: string
  close: () => void
  saved: (idea: Idea) => void
}) {
  const { session, notify } = useSite()
  const feedback = useText(feedbackText)
  const { locale } = useLocale()
  const t = useText(discoveryText)
  const refresh = useDiscoveryRefresh()
  const [draft, update] = useState(() => blankIdea(config, session.user.id, original))
  const [invalid, mark] = useState(false)
  const set = (key: keyof IdeaDraft) => (raw: string) => {
    update((prev) => ({ ...prev, [key]: raw }))
    mark(false)
  }
  const save = useCommand<Idea>(async (item) => {
    saved(item)
    notify(t('saved'))
    await refresh()
  })
  const dateError = !!(draft.start_date && draft.end_date && draft.end_date < draft.start_date)
  function submit(version?: number) {
    if (save.isPending) return
    const input = ideaBody(draft, config.fields, original)
    if (
      dateError ||
      [input.title, input.hypothesis, input.metric, input.problem, input.expected_effect].some((s) => !s)
    ) {
      mark(true)
      return
    }
    if (!original) {
      save.mutate({
        path: signalId ? signalPath(signalId) + '/ideas' : ideasPath(config.project_id),
        options: { method: 'POST', body: input },
      })
      return
    }
    const changes = ideaChanges(input, original)
    if (!Object.keys(changes).length) return close()
    save.mutate({
      path: ideaPath(original.id),
      options: { method: 'PATCH', version: version ?? original.version, body: changes },
    })
  }
  function onSubmit(e: FormEvent) {
    e.preventDefault()
    submit()
  }
  const conflict = original && failure(save.error).status === 412
  return (
    <Dialog title={t(original ? 'edit' : 'new')} size="wide" busy={save.isPending} onClose={close}>
      <form className="dialog-form svc-form" onSubmit={onSubmit}>
        {signalId && <p className="svc-group">{feedback('ideaHint')}</p>}
        <InputField
          label={t('title')}
          focus
          value={draft.title}
          required
          maxLength={255}
          onChange={set('title')}
        />
        <div className="grid-pair">
          <SelectField label={t('type')} value={draft.type_id} required onChange={set('type_id')}>
            {config.types
              .filter((type) => type.active || type.id === draft.type_id)
              .map((type) => (
                <option key={type.id} value={type.id}>
                  {type.name}
                </option>
              ))}
          </SelectField>
          <MemberChoice
            project={config.project_id}
            label={t('owner')}
            value={draft.owner_id}
            onChange={set('owner_id')}
            current={original?.owner ?? { id: session.user.id, name: session.user.name }}
          />
        </div>
        <Paragraph label={t('problem')} value={draft.problem} onChange={set('problem')} />
        <Paragraph label={t('hypothesis')} value={draft.hypothesis} onChange={set('hypothesis')} />
        <Paragraph
          label={t('expected_effect')}
          value={draft.expected_effect}
          onChange={set('expected_effect')}
        />
        <div className="grid-pair">
          <InputField
            label={t('metric')}
            value={draft.metric}
            onChange={set('metric')}
            maxLength={500}
            required
          />
          <Decimal label={t('target')} value={draft.target} onChange={set('target')} required />
        </div>
        <fieldset className="svc-group">
          <legend>{t('rice')}</legend>
          <div className="grid-pair">
            <Decimal
              label={t('reach')}
              value={draft.reach}
              min={0}
              max={2147483647}
              step={1}
              onChange={set('reach')}
            />
            <SelectField label={t('effect')} value={draft.impact} onChange={set('impact')}>
              <option value="">{t('unspecified')}</option>
              {impacts.map((n) => (
                <option key={n} value={String(n)}>
                  {n.toLocaleString(locale)}
                </option>
              ))}
            </SelectField>
            <Decimal
              label={t('confidence')}
              value={draft.confidence_pct}
              min={0}
              max={100}
              step={0.0001}
              onChange={set('confidence_pct')}
            />
            <Decimal
              label={t('effort')}
              value={draft.effort}
              min={0.000001}
              max={99999999}
              onChange={set('effort')}
            />
          </div>
          <p className="small muted">{t('formula')}</p>
        </fieldset>
        <fieldset className="svc-group">
          <legend>{t('planning')}</legend>
          <Decimal
            label={t('rank')}
            hint={t('rankHint')}
            value={draft.rank_value}
            min={0}
            max={2147483647}
            step={1}
            required={!!original}
            onChange={set('rank_value')}
          />
          <div className="grid-pair">
            <InputField
              label={t('start')}
              value={draft.start_date}
              type="date"
              onChange={set('start_date')}
            />
            <InputField label={t('end')} value={draft.end_date} type="date" onChange={set('end_date')} />
          </div>
          <ProgressOptions
            mode={draft.mode}
            level={draft.level}
            setMode={set('mode')}
            setLevel={set('level')}
          />
        </fieldset>
        {!!config.fields.length && (
          <fieldset className="svc-group">
            <legend>{t('additional')}</legend>
            {config.fields.map((field) => (
              <CustomField
                key={field.key}
                field={field}
                value={draft.fields[field.key] ?? ''}
                onChange={(v) => update((old) => ({ ...old, fields: { ...old.fields, [field.key]: v } }))}
              />
            ))}
          </fieldset>
        )}
        {(invalid || dateError) && (
          <p className="note error" role="alert">
            {t(dateError ? 'dateError' : 'invalid')}
          </p>
        )}
        {save.isError &&
          (conflict ? (
            <Conflict
              id={original.id}
              compare={(current) => <Compare config={config} current={current} draft={draft} />}
              retry={(current) => submit(current.version)}
            />
          ) : (
            <SaveProblem error={save.error} />
          ))}
        <div className="dialog-actions">
          <Cancel onClick={close} disabled={save.isPending} />
          <Submit busy={save.isPending} disabled={conflict || dateError}>
            {t(original ? 'save' : 'new')}
          </Submit>
        </div>
      </form>
    </Dialog>
  )
}
