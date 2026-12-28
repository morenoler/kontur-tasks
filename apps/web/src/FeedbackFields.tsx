import { useState } from 'react'
import { UserPlus, X } from 'lucide-react'
import type { Person } from '../../../packages/contracts/src/types.js'
import type { FeedbackSource } from '../../../packages/contracts/src/feedback.js'
import { useText } from './locale'
import { usePages } from './work-context'
import { SelectField } from './service-common'
import { More, Problem } from './ui'
import { feedbackText } from './feedback-text'
import { settingsPath } from './discovery-model'

export function Names({ owner, people }: { owner: Person | null; people: Person[] }) {
  const t = useText(feedbackText)
  return (
    <div className="feedback-chips">
      <strong>
        {owner?.name ?? t('unavailable')} · {t('sourceOwner')}
      </strong>
      {people.map((p) => (
        <span key={p.id}>{p.name}</span>
      ))}
    </div>
  )
}

type Props = { source: FeedbackSource; readers: Person[]; change: (people: Person[]) => void }
export function Audience({ source, readers, change }: Props) {
  const t = useText(feedbackText)
  const members = usePages<Person>(settingsPath(source.project_id) + '/members?limit=100')
  const [id, pick] = useState('')
  const available = members.items.filter(
    (p) => p.id !== source.owner?.id && !readers.some((r) => r.id === p.id),
  )
  const next = available.find((m) => m.id === id)
  return (
    <fieldset className="svc-stack svc-group">
      <legend>{t('requested')}</legend>
      <p className="small muted">
        {t('sourceOwner')} · {source.owner?.name ?? t('unavailable')}
      </p>
      {readers.length ? (
        <div className="feedback-chips">
          {readers.map((person) => (
            <button
              className="button compact"
              key={person.id}
              type="button"
              aria-label={t('remove') + ' · ' + person.name}
              onClick={() => change(readers.filter((p) => p.id !== person.id))}
            >
              {person.name}
              <X size={14} aria-hidden />
            </button>
          ))}
        </div>
      ) : (
        <strong>{t('ownerOnly')}</strong>
      )}
      <div className="svc-line idea-baseline">
        <SelectField label={t('addReader')} value={next?.id ?? ''} onChange={pick}>
          <option value="">{t('choose')}</option>
          {available.map((person) => (
            <option key={person.id} value={person.id}>
              {person.name}
            </option>
          ))}
        </SelectField>
        <button
          type="button"
          className="button"
          disabled={!next || readers.length >= 200}
          onClick={() => {
            if (next) {
              change([...readers, next])
              pick('')
            }
          }}
        >
          <UserPlus size={16} aria-hidden />
          {t('addReader')}
        </button>
      </div>
      {members.isError && <Problem reason={members.error} retry={() => void members.refetch()} />}
      <More list={members} />
    </fieldset>
  )
}
