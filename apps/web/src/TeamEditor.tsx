import { useState } from 'react'
import type { BoardRef } from '../../../packages/contracts/src/boards.js'
import type { Team } from '../../../packages/contracts/src/goals.js'
import type { Member } from '../../../packages/contracts/src/types.js'
import { useText } from './locale'
import { goalText } from './goal-text'
import { useGoalEditor } from './goal-data'
import { teamSubmission, moveOwner } from './goal-model'
import { GoalFooter, OwnerField } from './GoalFields'
import { canManageTeam, canReadTeam } from './organization'
import { useProjects } from './project-context'
import { Dialog, More, Problem, requireConfirmation } from './ui'
import { usePages, useSite, useDebounced } from './work-context'

function TeamMembers({ owner, ids, set }: { owner: string; ids: string[]; set: (value: string[]) => void }) {
  const t = useText(goalText)
  const [query, search] = useState('')
  const term = useDebounced(query.trim())
  const members = usePages<Member>('/members?limit=100' + (term ? '&q=' + encodeURIComponent(term) : ''))
  const active = (members.isError ? [] : members.items).filter(
    (m) => m.state === 'ACTIVE' && canReadTeam(m.role),
  )
  return (
    <fieldset className="goal-choices">
      <legend>
        {t('members')} · {t('memberCount')} {ids.length} / 500
      </legend>
      <input
        className="control"
        type="search"
        value={query}
        placeholder={t('memberSearch')}
        aria-label={t('memberSearch')}
        onChange={(e) => search(e.target.value)}
      />
      {members.isError && <Problem reason={members.error} retry={() => void members.refetch()} />}
      <div className="goal-members">
        {active.map((m) => (
          <label key={m.user_id} className="goal-check">
            <input
              type="checkbox"
              aria-label={m.name}
              checked={ids.includes(m.user_id)}
              disabled={m.user_id === owner || (!ids.includes(m.user_id) && ids.length >= 500)}
              onChange={(e) =>
                set(e.target.checked ? [...ids, m.user_id] : ids.filter((id) => id !== m.user_id))
              }
            />
            <span>
              {m.name}
              <small className="muted">{m.email}</small>
            </span>
          </label>
        ))}
        {!active.length && members.isSuccess && <span className="small muted">{t('noIssues')}</span>}
        <More list={members} />
      </div>
      {ids.length >= 500 && <small>{t('memberLimit')}</small>}
    </fieldset>
  )
}

export function TeamEditor({ team, close }: { team?: Team; close: () => void }) {
  const t = useText(goalText)
  const {
    tenant,
    session: { user },
  } = useSite()
  const [name, setName] = useState(team?.name ?? '')
  const [description, describe] = useState(team?.description ?? '')
  const [owner, choose] = useState(team?.owner_id ?? user.id)
  const [ids, set] = useState(team?.member_ids ?? [user.id])
  const [project, select] = useState(team?.board_id ? 'keep' : '')
  const [board, selectBoard] = useState(team?.board_id ?? '')
  const projects = useProjects()
  const picking = !!project && project !== 'keep'
  const boards = usePages<BoardRef>('/projects/' + project + '/boards', picking)
  const body = teamSubmission(
    { name, description, owner_id: owner, member_ids: ids, board_id: board || null },
    team,
  )
  const ready = !!body && Object.keys(body).length > 0 && (!picking || !!board)
  const save = useGoalEditor<Team>('teams', close, team)
  return (
    <Dialog size="wide" title={t(team ? 'editTeam' : 'createTeam')} busy={save.isPending} onClose={close}>
      <form
        className="dialog-form goal-form"
        onKeyDown={requireConfirmation}
        onSubmit={(e) => {
          e.preventDefault()
          if (ready) save.submit(body)
        }}
      >
        <p className="muted small">{t('teamAccess')}</p>
        <div className="goal-fields">
          <label className="field">
            {t('teamName')}
            <input
              className="control"
              data-focus
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={160}
            />
          </label>
          <OwnerField
            value={owner}
            set={(next) => {
              choose(next)
              set(moveOwner(ids, next))
            }}
            editable={!!team || canManageTeam(tenant.role)}
            initial={team?.owner_id}
          />
        </div>
        <label className="field">
          {t('description')}
          <textarea
            className="control"
            rows={3}
            maxLength={4000}
            value={description}
            onChange={(e) => describe(e.target.value)}
          />
        </label>
        <div className="goal-fields">
          <div>
            <label className="field">
              {t('boardProject')}
              <select
                className="control"
                value={project}
                onChange={(e) => {
                  select(e.target.value)
                  selectBoard(e.target.value === 'keep' ? (team?.board_id ?? '') : '')
                }}
              >
                {team?.board_id && <option value="keep">{t('keepBoard')}</option>}
                <option value="">{t('noBoard')}</option>
                {!projects.isError &&
                  projects.items
                    .filter((p) => !p.archived_at)
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.key} · {p.name}
                      </option>
                    ))}
              </select>
            </label>
            {projects.isError && <Problem reason={projects.error} />}
            <More list={projects} />
          </div>
          {picking && (
            <div>
              <label className="field">
                {t('teamBoard')}
                <select
                  className="control"
                  value={board}
                  required
                  onChange={(e) => selectBoard(e.target.value)}
                >
                  <option value="">{t('selectBoard')}</option>
                  {!boards.isError &&
                    boards.items.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                </select>
              </label>
              {boards.isError && <Problem reason={boards.error} retry={() => void boards.refetch()} />}
              <More list={boards} />
            </div>
          )}
        </div>
        <TeamMembers owner={owner} ids={ids} set={set} />
        <GoalFooter close={close} save={save} ready={ready} creating={!team} />
      </form>
    </Dialog>
  )
}
