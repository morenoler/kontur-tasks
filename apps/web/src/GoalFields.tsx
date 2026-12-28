import type { Goal, Team } from '../../../packages/contracts/src/goals.js'
import { useText, common } from './locale'
import { goalText } from './goal-text'
import { useGoalMembers } from './goal-data'
import { states, numberInput } from './goal-model'
import { Cancel, More, Problem, Submit } from './ui'
import { useSite } from './work-context'

export function OwnerField({
  value,
  set,
  editable,
  initial,
}: {
  value: string
  set: (next: string) => void
  editable: boolean
  initial?: string
}) {
  const people = useGoalMembers()
  const {
    session: { user },
  } = useSite()
  const t = useText(goalText)
  return (
    <div>
      <label className="field">
        {t('owner')}
        <select className="control" disabled={!editable} value={value} onChange={(e) => set(e.target.value)}>
          {!people.name(value) && (
            <option value={value}>
              {user.id === value
                ? user.name
                : t(people.hasNextPage || people.isPending ? 'loading' : 'missingUser')}
            </option>
          )}
          {people.active.map((m) => (
            <option key={m.user_id} value={m.user_id}>
              {m.name} · {m.email}
            </option>
          ))}
        </select>
      </label>
      {people.isError && <Problem reason={people.error} retry={() => void people.refetch()} />}
      {editable && <More list={people} />}
      {initial === user.id && initial !== value && <p className="small note warning">{t('ownerChanges')}</p>}
    </div>
  )
}
export function TeamSelect({
  value,
  set,
  items,
  filter = false,
}: {
  value: string | null
  set: (next: string | null) => void
  items: Team[]
  filter?: boolean
}) {
  const t = useText(goalText)
  return (
    <label className="field">
      {t(filter ? 'teamFilter' : 'team')}
      <select value={value ?? ''} className="control" onChange={(e) => set(e.target.value || null)}>
        <option value="">{t(filter ? 'allTeams' : 'noTeam')}</option>
        {items.map((team) => (
          <option value={team.id} key={team.id}>
            {team.name}
          </option>
        ))}
      </select>
    </label>
  )
}
export function StateField({ value, set }: { value: Goal['state']; set: (next: Goal['state']) => void }) {
  const t = useText(goalText)
  return (
    <label className="field">
      {t('state')}
      <select className="control" value={value} onChange={(e) => set(e.target.value as Goal['state'])}>
        {states.map((s) => (
          <option key={s} value={s}>
            {t(s)}
          </option>
        ))}
      </select>
    </label>
  )
}
export function NumberField({
  name,
  value,
  set,
}: {
  name: 'baseline' | 'target' | 'current'
  value: string
  set: (next: string) => void
}) {
  const t = useText(goalText)
  const invalid = !!value && numberInput(value) === null
  return (
    <div>
      <label className="field">
        {t(name)}
        <input
          className="control"
          inputMode="decimal"
          value={value}
          required
          aria-invalid={invalid}
          aria-describedby={invalid ? 'invalid-' + name : undefined}
          onChange={(e) => set(e.target.value)}
        />
      </label>
      {invalid && (
        <span className="small" role="alert" id={'invalid-' + name}>
          {t('numberHint')}
        </span>
      )}
    </div>
  )
}
export function GoalFooter({
  close,
  save,
  ready,
  creating = false,
  label,
}: {
  close: () => void
  save: { isPending: boolean; error: unknown }
  ready: boolean
  creating?: boolean
  label?: string
}) {
  const c = useText(common)
  return (
    <>
      {save.error != null && <Problem reason={save.error} />}
      <div className="dialog-actions">
        <Cancel onClick={close} disabled={save.isPending} />
        <Submit busy={save.isPending} disabled={!ready}>
          {label ?? c(creating ? 'create' : 'save')}
        </Submit>
      </div>
    </>
  )
}
