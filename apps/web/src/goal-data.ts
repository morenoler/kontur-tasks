import { useQuery } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import type { Goal, Team } from '../../../packages/contracts/src/goals.js'
import type { Member } from '../../../packages/contracts/src/types.js'
import { useText } from './locale'
import { goalText } from './goal-text'
import { canReadTeam } from './organization'
import { useCommand, useInvalidate, usePages, useRefreshAccess, useSite } from './work-context'

export function useGoalRecord<T>(endpoint: string, enabled = true) {
  const { key, api } = useSite()
  return useQuery({
    queryKey: [...key, endpoint],
    enabled,
    queryFn: ({ signal }) => api.request<T>(endpoint, { signal }),
  })
}
export function useGoalMembers() {
  const members = usePages<Member>('/members?limit=100')
  const active = (members.isError ? [] : members.items).filter(
    (m) => m.state === 'ACTIVE' && canReadTeam(m.role),
  )
  return { ...members, active, name: (id: string) => active.find((m) => m.user_id === id)?.name }
}
export function useGoalTeams() {
  return usePages<Team>('/teams?limit=100')
}
export function useGoalEditor<T extends Goal | Team>(
  type: 'teams' | 'goals',
  close: () => void,
  previous?: T,
) {
  const { path, notify } = useSite()
  const t = useText(goalText)
  const navigate = useNavigate()
  const sync = useRefreshAccess()
  const invalidate = useInvalidate()
  const endpoint = '/' + type
  const save = useCommand<T>(async (item) => {
    if (
      previous &&
      (type === 'teams' ||
        item.owner_id !== previous.owner_id ||
        ('team_id' in item && 'team_id' in previous && item.team_id !== previous.team_id))
    )
      await sync()
    else await invalidate(endpoint, '/goal-updates')
    close()
    if (!previous) navigate(path(endpoint + '/' + item.id))
    notify(t('saved'))
  })
  return {
    ...save,
    submit: (body: unknown) =>
      save.mutate({
        path: endpoint + (previous ? '/' + previous.id : ''),
        options: { method: previous ? 'PATCH' : 'POST', version: previous?.version, body },
      }),
  }
}
