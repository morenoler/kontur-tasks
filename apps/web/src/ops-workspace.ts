import { useInfiniteQuery } from '@tanstack/react-query'
import type { OpsWorkspace } from '../../../packages/contracts/src/ops-incidents.js'
import { useSite } from './work-context'

type Section = 'groups' | 'incidents' | 'problems'
type Item<S extends Section> = OpsWorkspace[S]['data'][number]
export function useOpsWorkspace<S extends Section>(
  serviceId: string,
  section: S,
  closed: boolean,
  enabled = true,
) {
  const { key, api } = useSite()
  const route =
    '/ops/services/' + serviceId + '/workspace?section=' + section + '&include_closed=' + closed + '&limit=50'
  const list = useInfiniteQuery({
    queryKey: [...key, route],
    queryFn: ({ signal, pageParam }) =>
      api.request<OpsWorkspace>(route + (pageParam ? '&cursor=' + encodeURIComponent(pageParam) : ''), {
        signal,
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => (last[section].has_more ? last[section].next_cursor : null),
    refetchInterval: 30000,
    gcTime: 0,
    enabled,
  })
  const items: Item<S>[] = []
  if (list.isSuccess) for (const page of list.data.pages) items.push(...page[section].data)
  return { ...list, items, canRespond: list.isSuccess && list.data.pages[0]?.can_respond === true }
}
