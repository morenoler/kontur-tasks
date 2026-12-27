import { useInfiniteQuery } from '@tanstack/react-query'
import { useMemo } from 'react'
import type { Page } from './api'
import type { SearchRow } from './read-models'
import { useSite } from './work-context'

export const rowFields = [
  'key', 'summary', 'project', 'type', 'status', 'assignee', 'priority', 'due', 'reporter', 'resolution', 'parent',
  'created', 'updated',
] as const

export function useSearch(jql: string, enabled = true, quick = false) {
  const { key, api } = useSite()
  const results = useInfiniteQuery({
    queryKey: [...key, '/search', jql, quick],
    queryFn: ({ pageParam, signal }) => api.request<Page<SearchRow>>('/search', {
      method: 'POST', signal,
      body: {
        jql, fields: quick ? ['key', 'summary', 'type'] : rowFields,
        limit: quick ? 6 : 50, ...(pageParam ? { cursor: pageParam } : {}),
      },
    }),
    enabled: enabled && jql.length > 0,
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.has_more ? last.next_cursor : null,
    staleTime: quick ? 8000 : 15000,
    gcTime: quick ? 30000 : 300000,
  })
  const items = useMemo(() => results.data?.pages.flatMap((page) => page.data) ?? [], [results.data])
  return { ...results, items }
}
