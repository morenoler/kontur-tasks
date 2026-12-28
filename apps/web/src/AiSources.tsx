import { useInfiniteQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { X } from 'lucide-react'
import type { ProjectDetail } from '../../../packages/contracts/src/types.js'
import { ordinaryType } from '../../../packages/contracts/src/ops-options.js'
import type { Page } from './api'
import { useDebounced, useSite } from './work-context'
import { CheckField, InputField, toggled, useServiceQuery } from './service-common'
import { More, Problem } from './ui'
import { useCatalogLabel } from './project-context'
import { Loading } from './frame'
import { useText } from './locale'
import { aiText } from './ai-text'
import type { AiProject } from './ai-model'

export function TypeChoice({
  project,
  ids,
  onChange,
}: {
  project: AiProject
  ids: string[]
  onChange: (v: string[]) => void
}) {
  const t = useText(aiText)
  const label = useCatalogLabel()
  const details = useServiceQuery<ProjectDetail>('/projects/' + project.id)
  if (details.isError) return <Problem reason={details.error} retry={() => void details.refetch()} />
  if (!details.data) return <Loading />
  return (
    <fieldset className="svc-group">
      <legend>{t('types')}</legend>
      <div className="svc-checks">
        {details.data.types.filter(ordinaryType).map((type) => (
          <CheckField
            key={type.id}
            label={label(type)}
            checked={ids.includes(type.id)}
            disabled={ids.length >= 10 && !ids.includes(type.id)}
            onChange={() => onChange(toggled(ids, type.id))}
          />
        ))}
      </div>
      <p className="small muted">{t('allTypes')}</p>
    </fieldset>
  )
}

export type PickedIssue = { id: string; key: string }
export function SourceChoice({
  project,
  selected,
  onChange,
}: {
  project: AiProject
  selected: PickedIssue[]
  onChange: (value: PickedIssue[]) => void
}) {
  const { key, api } = useSite()
  const t = useText(aiText)
  const [search, query] = useState('')
  const text = useDebounced(search.trim())
  const constraint = /^[A-Z][A-Z0-9]{1,9}-[1-9]\d*$/i.test(text)
    ? 'issue = ' + text.toUpperCase()
    : 'summary ~ ' + JSON.stringify(text)
  const jql = 'project = ' + project.key + (text ? ' AND ' + constraint : '')
  const list = useInfiniteQuery({
    queryKey: [...key, '/ai/selection', jql],
    gcTime: 0,
    queryFn: ({ pageParam, signal }) =>
      api.request<Page<PickedIssue & { summary: string }>>('/search', {
        method: 'POST',
        body: { jql, fields: ['key', 'summary'], limit: 10, ...(pageParam && { cursor: pageParam }) },
        signal,
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => (page.has_more ? page.next_cursor : null),
  })
  const items = list.data?.pages.flatMap((p) => p.data) ?? []
  function remove(id: string) {
    onChange(selected.filter((i) => i.id !== id))
  }
  return (
    <fieldset className="svc-group">
      <legend>
        {t('selection')} · {selected.length}/10
      </legend>
      <InputField type="search" label={t('find')} value={search} onChange={query} maxLength={255} />
      {selected.length > 0 && (
        <div className="svc-actions">
          {selected.map((item) => (
            <button
              key={item.id}
              className="button compact"
              type="button"
              aria-label={t('clear') + ' ' + item.key}
              onClick={() => remove(item.id)}
            >
              {item.key}
              <X size={14} aria-hidden />
            </button>
          ))}
        </div>
      )}
      {list.isError ? (
        <Problem reason={list.error} retry={() => void list.refetch()} />
      ) : list.isPending ? (
        <Loading />
      ) : !items.length ? (
        <p className="small muted">{t('noTasks')}</p>
      ) : (
        <div className="ai-choices">
          {items.map(({ id, key, summary }) => {
            const checked = selected.some((row) => row.id === id)
            return (
              <CheckField
                key={id}
                label={key + ' · ' + summary}
                checked={checked}
                disabled={!checked && selected.length >= 10}
                onChange={() => (checked ? remove(id) : onChange([...selected, { id, key }]))}
              />
            )
          })}
        </div>
      )}
      <More list={list} />
    </fieldset>
  )
}
