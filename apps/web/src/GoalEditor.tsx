import { Temporal } from '@js-temporal/polyfill'
import { useState } from 'react'
import type { Goal, Team } from '../../../packages/contracts/src/goals.js'
import { useText } from './locale'
import { goalText } from './goal-text'
import { useGoalEditor, useGoalTeams, useGoalRecord } from './goal-data'
import { goalInitial, goalSubmission, validLabels } from './goal-model'
import { GoalFooter, NumberField, OwnerField, StateField, TeamSelect } from './GoalFields'
import { useOrganizationPermissions } from './project-context'
import { Dialog, More, Problem, requireConfirmation } from './ui'
import { useSite } from './work-context'

export function GoalEditor({ goal, team, close }: { goal?: Goal; team?: Team; close: () => void }) {
  const t = useText(goalText)
  const {
    session: { user },
  } = useSite()
  const perms = useOrganizationPermissions()
  const manage = !!perms.data?.permissions.includes('goal.manage')
  const teams = useGoalTeams()
  const [form, set] = useState(() => {
    const today = Temporal.Now.plainDateISO(user.timezone)
    return goalInitial(user.id, today.toString(), today.add({ months: 3 }).toString(), goal, team)
  })
  const available = (teams.isError ? [] : teams.items).filter(
    (m) => manage || m.id === goal?.team_id || m.member_ids.includes(user.id),
  )
  const current = useGoalRecord<Team>(
    '/teams/' + form.team_id,
    !!form.team_id && !available.some((m) => m.id === form.team_id),
  )
  if (!current.isError && current.data && !available.some((m) => m.id === current.data.id))
    available.push(current.data)
  const patch = (changes: Partial<typeof form>) => set({ ...form, ...changes })
  const save = useGoalEditor<Goal>('goals', close, goal)
  const linked = goal?.links.find((link) => link.primary)
  const locked = linked && (linked.sync_dates || linked.sync_labels || linked.sync_name)
  const body = goalSubmission(form, goal)
  const ready = !!body && Object.keys(body).length > 0
  const labelsOk = validLabels(form.labels.map((label) => label.trim()).filter(Boolean))
  return (
    <Dialog size="wide" title={t(goal ? 'editGoal' : 'createGoal')} onClose={close} busy={save.isPending}>
      <form
        className="dialog-form goal-form"
        onKeyDown={requireConfirmation}
        onSubmit={(e) => {
          e.preventDefault()
          if (ready) save.submit(body)
        }}
      >
        {locked && (
          <p className="note">
            {t('locked')} · {linked.key}
          </p>
        )}
        <label className="field">
          {t('goalName')}
          <input
            className="control"
            required
            data-focus
            maxLength={255}
            disabled={linked?.sync_name}
            value={form.name}
            onChange={(e) => patch({ name: e.target.value })}
          />
        </label>
        <div className="goal-fields">
          <div>
            <TeamSelect value={form.team_id} set={(team_id) => patch({ team_id })} items={available} />
            <p className="muted small">{t(form.team_id ? 'restricted' : 'internal')}</p>
            {teams.isError && <Problem reason={teams.error} retry={() => void teams.refetch()} />}
            <More list={teams} />
          </div>
          <OwnerField
            value={form.owner_id}
            set={(owner_id) => patch({ owner_id })}
            editable={manage}
            initial={goal?.owner_id}
          />
        </div>
        <div className="goal-fields goal-trio">
          <StateField value={form.state} set={(state) => patch({ state })} />
          <label className="field">
            {t('start')}
            <input
              className="control"
              type="date"
              required
              disabled={linked?.sync_dates}
              value={form.start_date}
              onChange={(e) => patch({ start_date: e.target.value })}
            />
          </label>
          <label className="field">
            {t('end')}
            <input
              className="control"
              type="date"
              required
              disabled={linked?.sync_dates}
              min={form.start_date}
              value={form.end_date}
              onChange={(e) => patch({ end_date: e.target.value })}
            />
          </label>
        </div>
        {!!form.end_date && form.start_date > form.end_date && (
          <p role="alert" className="small">
            {t('dateOrder')}
          </p>
        )}
        <label className="field">
          {t('description')}
          <textarea
            className="control"
            rows={3}
            maxLength={4000}
            value={form.description}
            onChange={(e) => patch({ description: e.target.value })}
          />
        </label>
        <div>
          <label className="field">
            {t('labels')}
            <textarea
              className="control"
              rows={2}
              aria-describedby="goal-label-hint"
              aria-invalid={!labelsOk}
              disabled={linked?.sync_labels}
              value={form.labels.join('\n')}
              onChange={(e) => patch({ labels: e.target.value.split('\n') })}
            />
          </label>
          <small id="goal-label-hint" className="muted">
            {t('labelsHint')}
          </small>
          {!labelsOk && (
            <p role="alert" className="small">
              {t('labelsInvalid')}
            </p>
          )}
        </div>
        <fieldset className="goal-scale">
          <legend>
            <label className="goal-check">
              <input
                type="checkbox"
                checked={form.measured}
                onChange={(e) => patch({ measured: e.target.checked })}
              />
              {t('measured')}
            </label>
          </legend>
          {form.measured && (
            <>
              <label className="field">
                {t('unit')}
                <input
                  className="control"
                  value={form.unit}
                  required
                  maxLength={40}
                  onChange={(e) => patch({ unit: e.target.value })}
                />
              </label>
              <div className="goal-fields goal-trio">
                {(['baseline', 'target', 'current'] as const).map((name) => (
                  <NumberField key={name} name={name} value={form[name]} set={(v) => patch({ [name]: v })} />
                ))}
              </div>
              {form.target !== '' && form.target === form.baseline && (
                <small className="muted">{t('noProgress')}</small>
              )}
            </>
          )}
        </fieldset>
        <GoalFooter close={close} save={save} ready={ready} creating={!goal} />
      </form>
    </Dialog>
  )
}
