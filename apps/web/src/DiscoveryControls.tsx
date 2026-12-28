import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import type { ReactNode } from 'react'
import type { Idea } from '../../../packages/contracts/src/ideas.js'
import type { Person } from '../../../packages/contracts/src/types.js'
import { failure } from './identity'
import { useText } from './locale'
import { More, Problem } from './ui'
import { SelectField } from './service-common'
import { useInvalidate, usePages, useSite } from './work-context'
import { discoveryText } from './discovery-text'
import { ideaPath, levelName, settingsPath } from './discovery-model'

export function useDiscoveryRefresh() {
  const invalidate = useInvalidate()
  return () => invalidate('/ideas/', '/discovery/', '/projects/', '/feedback/')
}

export function SaveProblem({ error }: { error: unknown }) {
  const t = useText(discoveryText)
  const { errors, status } = failure(error)
  const first = errors?.[0]?.code
  const message =
    first === 'CYCLE'
      ? 'cycle'
      : first === 'DELIVERY_REQUIRED'
        ? 'needsWork'
        : first === 'IN_USE'
          ? 'schemaNotice'
          : first === 'INVALID_RANGE'
            ? 'dateError'
            : status === 422
              ? 'invalid'
              : undefined
  return <Problem reason={error}>{message && t(message)}</Problem>
}

export function MemberChoice({
  project,
  label,
  value,
  onChange,
  skip = [],
  current,
  required = true,
}: {
  project: string
  label: string
  value: string
  onChange: (id: string) => void
  skip?: string[]
  current?: Person | null
  required?: boolean
}) {
  const t = useText(discoveryText)
  const people = usePages<Person>(settingsPath(project) + '/members?limit=100')
  const options = people.items.filter((member) => member.id === value || !skip.includes(member.id))
  if (current && !options.some((m) => m.id === current.id)) options.unshift(current)
  return (
    <div className="idea-member">
      <SelectField label={label} value={value} required={required} onChange={onChange}>
        <option value="">{t('choose')}</option>
        {options.map((member) => (
          <option key={member.id} value={member.id}>
            {member.name}
          </option>
        ))}
      </SelectField>
      {people.isError && <Problem reason={people.error} />}
      <More list={people} />
    </div>
  )
}

type FieldProps = {
  label: string
  value: string
  onChange: (raw: string) => void
  required?: boolean
  maxLength?: number
}
export function Paragraph({ label, value, onChange, required = true, maxLength = 12000 }: FieldProps) {
  return (
    <label className="field">
      {label}
      <textarea
        className="control"
        aria-label={label}
        rows={3}
        maxLength={maxLength}
        required={required}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  )
}
export function Decimal({
  label,
  value,
  onChange,
  required = false,
  step = 0.000001,
  min = -999999999,
  max = 999999999,
  hint,
}: FieldProps & {
  min?: number
  max?: number
  step?: number | 'any'
  hint?: string
}) {
  return (
    <label className="field">
      {label}
      <input
        type="number"
        aria-label={label}
        className="control"
        value={value}
        required={required}
        min={min}
        max={max}
        step={step}
        onChange={(e) => onChange(e.target.value)}
      />
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  )
}

export function ProgressOptions({
  mode,
  level,
  setMode,
  setLevel,
}: {
  mode: Idea['mode']
  level: string
  setMode: (value: Idea['mode']) => void
  setLevel: (value: string) => void
}) {
  const t = useText(discoveryText)
  return (
    <div className="svc-line">
      <SelectField
        label={t('mode')}
        value={mode}
        onChange={(value) => setMode(value === 'POINTS' ? 'POINTS' : 'COUNT')}
      >
        <option value="COUNT">{t('COUNT')}</option>
        <option value="POINTS">{t('POINTS')}</option>
      </SelectField>
      <SelectField label={t('level')} value={level} onChange={setLevel}>
        {[1, 0, -1].map((n) => (
          <option key={n} value={String(n)}>
            {t(levelName(n))}
          </option>
        ))}
      </SelectField>
    </div>
  )
}

export function Conflict({
  id,
  compare,
  retry,
}: {
  id: string
  compare: (current: Idea) => ReactNode
  retry: (current: Idea) => void
}) {
  const t = useText(discoveryText)
  const { key, api } = useSite()
  const current = useQuery({
    queryKey: [...key, ideaPath(id), 'compare'],
    queryFn: ({ signal }) => api.request<Idea>(ideaPath(id), { signal }),
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: 'always',
  })
  return (
    <section role="alert" className="svc-stack idea-conflict">
      <p>{t('conflict')}</p>
      {current.isError ? (
        <Problem reason={current.error} />
      ) : (
        current.isSuccess &&
        !current.isFetching && (
          <>
            {compare(current.data)}
            <button type="button" className="button" onClick={() => retry(current.data)}>
              {t('retry')}
            </button>
          </>
        )
      )}
    </section>
  )
}

export function StagePill({ stage }: { stage: Idea['stage'] }) {
  const t = useText(discoveryText)
  return <span className={'idea-stage is-' + stage}>{t(stage)}</span>
}

export function LinkPicker({
  project,
  skip,
  onLink,
  busy,
}: {
  project: string
  skip: string[]
  onLink: (id: string) => void
  busy: boolean
}) {
  const t = useText(discoveryText)
  const [value, choose] = useState('')
  const ideas = usePages<Idea>('/projects/' + project + '/ideas?limit=100')
  const active = value && !skip.includes(value)
  return (
    <>
      <div className="svc-line idea-baseline">
        <SelectField label={t('solution')} value={active ? value : ''} onChange={choose}>
          <option value="">{t('choose')}</option>
          {ideas.items
            .filter((i) => !skip.includes(i.id))
            .map((item) => (
              <option key={item.id} value={item.id}>
                {item.title}
              </option>
            ))}
        </SelectField>
        <button type="button" className="button" disabled={!active || busy} onClick={() => onLink(value)}>
          {t('connect')}
        </button>
      </div>
      {ideas.isError && <Problem reason={ideas.error} />}
      <More list={ideas} />
    </>
  )
}
