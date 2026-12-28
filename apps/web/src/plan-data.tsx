import { useQuery } from '@tanstack/react-query'
import { createContext, useContext, useMemo, useState, type ReactNode } from 'react'
import type {
  Plan,
  PlanOptions,
  PlanSource,
  Scenario,
  ScenarioPatch,
  PlanIssue,
} from '../../../packages/contracts/src/plans.js'
import { useCommand, useInvalidate, useSite } from './work-context'
import { useText } from './locale'
import { planText } from './plan-text'

export function usePlanQuery<T>(endpoint: string, enabled = true) {
  const { key, api } = useSite()
  return useQuery({
    queryKey: [...key, endpoint],
    enabled,
    ...(endpoint.includes('?compare_to=') && { gcTime: 0, staleTime: 0 }),
    queryFn: ({ signal }) => api.request<T>(endpoint, { signal }),
  })
}
export function sources(options: PlanOptions, kind: PlanSource['source_type'], creating = false) {
  if (kind === 'FILTER') return options.filters
  const manageable = new Set(options.projects.filter((p) => p.can_manage).map((p) => p.id))
  const projects = new Map(options.projects.map((p) => [p.id, p]))
  if (kind === 'BOARD')
    return options.boards
      .filter((b) => !creating || manageable.has(b.home_project_id))
      .map((b) => ({
        id: b.id,
        name: [projects.get(b.home_project_id)?.key, b.name].filter(Boolean).join(' · '),
      }))
  return options.projects
    .filter((p) => !creating || p.can_manage)
    .map((p) => ({ id: p.id, name: p.key + ' · ' + p.name }))
}
export type IssueName = Pick<PlanIssue, 'key' | 'summary' | 'issue_id'>
const names = (items: { id: string; name: string }[]) => new Map(items.map((item) => [item.id, item.name]))
export function usePlanState(plan: Plan, scenario: Scenario, options: PlanOptions) {
  return useMemo(() => {
    const visible = new Map<string, IssueName>(
      [
        ...(scenario.comparison?.baseline?.references ?? []),
        ...scenario.ancestors,
        ...scenario.external,
        ...scenario.issues,
      ].map((row) => [row.issue_id, row]),
    )
    return {
      plan,
      scenario,
      options,
      visible,
      canManage: plan.can_manage && scenario.can_manage,
      teams: names(options.teams),
      users: names(options.users),
      initiatives: names(scenario.initiatives),
      previousInitiatives: names(scenario.comparison?.baseline?.initiatives ?? scenario.initiatives),
      issues: new Map(scenario.issues.map((item) => [item.issue_id, item])),
      edgeDates: new Map(
        [...scenario.external, ...scenario.issues].map((item) => [
          item.issue_id,
          { start_date: item.start_date, due_date: item.due_date },
        ]),
      ),
    }
  }, [plan, scenario, options])
}
type State = ReturnType<typeof usePlanState>
const Context = createContext<State | null>(null)
export function PlanProvider({
  plan,
  scenario,
  options,
  children,
}: {
  plan: Plan
  scenario: Scenario
  options: PlanOptions
  children: ReactNode
}) {
  const value = usePlanState(plan, scenario, options)
  return <Context.Provider value={value}>{children}</Context.Provider>
}
export function usePlan() {
  const result = useContext(Context)
  if (!result) throw new Error('Missing plan provider')
  return result
}
export function usePlanRefresh() {
  const invalidate = useInvalidate()
  return () => invalidate('/plans', '/scenarios')
}
export function usePatchScenario(close: () => void) {
  const { scenario } = usePlan()
  const [initial] = useState(scenario)
  const { notify } = useSite()
  const t = useText(planText)
  const refresh = usePlanRefresh()
  const save = useCommand<Scenario>(async () => {
    await refresh()
    close()
    notify(t('saved'))
  })
  return {
    ...save,
    initial,
    patch: (body: ScenarioPatch) =>
      save.mutate({
        path: '/scenarios/' + initial.id,
        options: { method: 'PATCH', version: initial.version, body },
      }),
  }
}
