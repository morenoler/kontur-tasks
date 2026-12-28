import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { Goal } from '../../../packages/contracts/src/goals.js'
import type { PortfolioReceipt, Program } from '../../../packages/contracts/src/portfolio-model.js'
import { useGoalMembers } from './goal-data'
import { failure } from './identity'
import { useText } from './locale'
import { portfolioText } from './portfolio-text'
import { InputField, SelectField } from './service-common'
import { Cancel, Dialog, More, Problem, Submit } from './ui'
import { useCommand, useInvalidate, usePages, useRefreshAccess, useSite } from './work-context'

export const programs = '/portfolio/programs'
export const periods = '/portfolio/increments'
export const programPath = (id: string) => '/portfolio/' + encodeURIComponent(id)
export const periodPath = (program: string, id: string) =>
  programPath(program) + '?increment=' + encodeURIComponent(id)
export const portfolioInterval = () => 30000

export function PortfolioActions({
  save,
  ready,
  close,
  label,
}: {
  save: { isPending: boolean; error: unknown }
  ready: boolean
  close: () => void
  label?: string
}) {
  const t = useText(portfolioText)
  const { status, errors } = failure(save.error)
  const code = errors?.[0]?.code
  const reason =
    status === 412
      ? 'stale'
      : code === 'USER_UNAVAILABLE'
        ? 'managerError'
        : code === 'OUTSIDE_PLAN'
          ? 'outside'
          : code === 'DATES_REQUIRED'
            ? 'needsDates'
            : code === 'NOT_IN_SCENARIO' || code === 'TEAM_REQUIRED'
              ? 'scopeError'
              : null
  return (
    <>
      {save.error != null && <Problem reason={save.error}>{reason && t(reason)}</Problem>}
      <div className="dialog-actions">
        <Cancel onClick={close} disabled={save.isPending} />
        <Submit busy={save.isPending} disabled={!ready}>
          {label ?? t('save')}
        </Submit>
      </div>
    </>
  )
}

export function ProgramForm({ item, goal, close }: { item?: Program; goal?: Goal; close: () => void }) {
  const t = useText(portfolioText)
  const { session, path, notify } = useSite()
  const refresh = useInvalidate()
  const sync = useRefreshAccess()
  const navigate = useNavigate()
  const [name, setName] = useState(item?.name ?? '')
  const [manager_id, assign] = useState(item?.manager.id ?? session.user.id)
  const [goal_id, select] = useState(item?.goal.id ?? goal?.id ?? '')
  const members = useGoalMembers()
  const goals = usePages<Goal>('/goals?limit=100', !item && !goal)
  const choices = goal ? [goal] : goals.isError ? [] : goals.items.filter((g) => g.can_edit)
  const ready = !!(name.trim() && manager_id && (item || choices.some((g) => g.id === goal_id)))
  const save = useCommand<PortfolioReceipt>(async (result) => {
    if (item && item.manager.id !== manager_id) await sync()
    else await refresh('/portfolio/')
    close()
    if (!item) navigate(path(programPath(result.id)))
    notify(t('saved'))
  })
  return (
    <Dialog title={t(item ? 'edit' : 'create')} onClose={close} busy={save.isPending}>
      <form
        className="dialog-form svc-form"
        onSubmit={(event) => {
          event.preventDefault()
          if (!ready || save.isPending) return
          const fields = { name: name.trim(), manager_id }
          save.mutate(
            item
              ? {
                  path: programs + '/' + item.id,
                  options: { method: 'PUT', body: fields, version: item.version },
                }
              : { path: programs, options: { method: 'POST', body: { ...fields, goal_id } } },
          )
        }}
      >
        <InputField label={t('program')} required focus maxLength={160} value={name} onChange={setName} />
        {item ? (
          <p>
            {t('goal')} · {item.goal.name}
          </p>
        ) : (
          <div>
            <SelectField label={t('goal')} required value={goal_id} onChange={select}>
              <option value="">{t('choose')}</option>
              {choices.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </SelectField>
            {!goal && (
              <>
                {goals.isError && <Problem reason={goals.error} retry={() => void goals.refetch()} />}
                {goals.isSuccess && !choices.length && !goals.hasNextPage && (
                  <p className="note">{t('noGoals')}</p>
                )}
                <More list={goals} />
              </>
            )}
          </div>
        )}
        <div>
          <SelectField
            label={t('manager')}
            required
            value={manager_id}
            onChange={assign}
            hint={t('managerHint')}
          >
            {!members.name(manager_id) && (
              <option value={manager_id}>
                {manager_id === session.user.id ? session.user.name : item?.manager.name}
              </option>
            )}
            {members.active.map((m) => (
              <option key={m.user_id} value={m.user_id}>
                {m.name} · {m.email}
              </option>
            ))}
          </SelectField>
          {members.isError && <Problem reason={members.error} retry={() => void members.refetch()} />}
          <More list={members} />
        </div>
        <PortfolioActions save={save} ready={ready} close={close} label={item ? t('save') : t('create')} />
      </form>
    </Dialog>
  )
}
