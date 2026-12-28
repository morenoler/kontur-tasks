import { CalendarClock, UserRoundPlus, X } from 'lucide-react'
import { useState } from 'react'
import type { FilterGrant } from '../../../packages/contracts/src/search.js'
import type { Member } from '../../../packages/contracts/src/types.js'
import type { SavedFilter } from './read-models'
import { failure } from './identity'
import { Loading } from './frame'
import { useText } from './locale'
import { canReadTeam } from './organization'
import { subscriptionText } from './subscription-text'
import { Cancel, Dialog, More, Problem, Submit } from './ui'
import { useCommand, useInvalidate, usePages, useRefreshAccess, useSite } from './work-context'
import { FeatureGate } from './features'
import { Schedules } from './FilterDigests'

type Props = { filter: SavedFilter; close: () => void }
function Share({ filter, close }: Props) {
  const t = useText(subscriptionText)
  const { session, tenant, notify } = useSite()
  const refresh = useRefreshAccess()
  const invalidate = useInvalidate()
  const [initial] = useState(filter)
  const url = '/filters/' + filter.id + '/grants'
  const access = usePages<FilterGrant>(url + '?limit=100')
  const team = usePages<Member>('/members?limit=100', canReadTeam(tenant.role))
  const [changes, setChanges] = useState<Map<string, FilterGrant['role'] | null>>(new Map())
  const [person, select] = useState('')
  const grants = new Map(access.items.map((g) => [g.subject_id, g.role]))
  for (const [id, value] of changes)
    if (value) grants.set(id, value)
    else grants.delete(id)
  const names = new Map(team.items.map((m) => [m.user_id, m.name]))
  const choices = team.items.filter(
    (m) =>
      m.state === 'ACTIVE' &&
      m.user_id !== session.user.id &&
      m.role !== 'customer' &&
      !grants.has(m.user_id),
  )
  const save = useCommand(async () => {
    close()
    await refresh()
    notify(t('saved'))
  })
  const stale = failure(save.error).status === 412 || initial.version !== filter.version
  // A background refetch must not drop an edit to the local draft. Keep
  // submission blocked until the latest grant list has been reconciled.
  const locked = access.hasNextPage || !access.isSuccess || save.isPending || stale
  const savingBlocked = locked || access.isFetching
  const selected = choices.some((member) => member.user_id === person) ? person : ''
  const dirty =
    grants.size !== access.items.length || access.items.some((g) => grants.get(g.subject_id) !== g.role)
  function change(id: string, role: FilterGrant['role'] | null) {
    setChanges((prev) => new Map(prev).set(id, role))
  }
  return (
    <Dialog title={t('share') + ' · ' + filter.name} onClose={close} busy={save.isPending}>
      <form
        className="dialog-form"
        onSubmit={(e) => {
          e.preventDefault()
          if (savingBlocked || !dirty) return
          save.mutate({
            path: url,
            options: {
              method: 'PUT',
              version: initial.version,
              body: { grants: [...grants].map(([subject_id, role]) => ({ subject_id, role })) },
            },
          })
        }}
      >
        <p className="muted">{t('shareHint')}</p>
        {access.isPending ? (
          <Loading />
        ) : access.isError ? (
          <Problem reason={access.error} retry={() => void access.refetch()} />
        ) : (
          <>
            <div className="grant-add">
              <label className="field">
                {t('member')}
                <select
                  className="control"
                  value={selected}
                  data-focus
                  onChange={(e) => select(e.target.value)}
                >
                  <option value="">{t('choose')}</option>
                  {choices.map((m) => (
                    <option key={m.user_id} value={m.user_id}>
                      {m.name} · {m.email}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                className="button"
                disabled={locked || !selected || grants.size >= 500}
                onClick={() => {
                  change(selected, 'VIEW')
                  select('')
                }}
              >
                {t('grant')}
              </button>
            </div>
            {team.isError && <Problem reason={team.error} retry={() => void team.refetch()} />}
            <More list={team} />
            {!grants.size && <p className="muted">{t('private')}</p>}
            {[...grants].map(([id, role]) => {
              const name = names.get(id) ?? id
              return (
                <div className="grant-item" key={id}>
                  <strong>{name}</strong>
                  <select
                    className="control"
                    aria-label={t('share') + ' · ' + name}
                    value={role}
                    disabled={locked}
                    onChange={(e) => change(id, e.target.value as FilterGrant['role'])}
                  >
                    <option value="VIEW">{t('view')}</option>
                    <option value="EDIT">{t('edit')}</option>
                  </select>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={t('revoke') + ' · ' + name}
                    disabled={locked}
                    onClick={() => change(id, null)}
                  >
                    <X size={17} aria-hidden />
                  </button>
                </div>
              )
            })}
            {access.hasNextPage && <span className="muted">{t('incomplete')}</span>}
            <More list={access} />
            {access.items.some((g) => !grants.has(g.subject_id)) && (
              <div role="status" className="note warning">
                {t('revokeHint')}
              </div>
            )}
          </>
        )}
        {stale ? (
          <div role="alert" className="conflict">
            {t('stale')}
            <button
              type="button"
              className="button"
              onClick={() => {
                close()
                void invalidate('/filters')
              }}
            >
              {t('reload')}
            </button>
          </div>
        ) : (
          save.isError && <Problem reason={save.error} />
        )}
        <div className="dialog-actions">
          <Cancel onClick={close} disabled={save.isPending} />
          <Submit disabled={!dirty || savingBlocked} busy={save.isPending}>
            {t('save')}
          </Submit>
        </div>
      </form>
    </Dialog>
  )
}

export function FilterSharing({ filter }: { filter: SavedFilter }) {
  const t = useText(subscriptionText)
  const [mode, open] = useState<'share' | 'schedules'>()
  const close = () => open(undefined)
  return (
    <>
      {filter.role === 'OWNER' && (
        <button
          type="button"
          className="icon-button"
          onClick={() => open('share')}
          aria-label={t('share')}
          title={t('share')}
        >
          <UserRoundPlus size={17} aria-hidden />
        </button>
      )}
      <FeatureGate module="CHANNELS">
        <button type="button" className="button compact" onClick={() => open('schedules')}>
          <CalendarClock size={16} aria-hidden />
          {t('subscriptions')}
        </button>
      </FeatureGate>
      {mode === 'share' && filter.role === 'OWNER' && <Share filter={filter} close={close} />}
      {mode === 'schedules' && (
        <FeatureGate module="CHANNELS">
          <Schedules filter={filter} close={close} />
        </FeatureGate>
      )}
    </>
  )
}
