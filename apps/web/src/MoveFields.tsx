import {ordinaryType} from '../../../packages/contracts/src/ops-options.js'
import { useQueries } from '@tanstack/react-query'
import { useState } from 'react'
import type { MoveOptions } from '../../../packages/contracts/src/batches.js'
import type { FieldConfiguration } from '../../../packages/contracts/src/fields.js'
import type { ProjectDetail } from '../../../packages/contracts/src/types.js'
import type { Component } from '../../../packages/contracts/src/components.js'
import type { Release } from '../../../packages/contracts/src/releases.js'
import { useProject, useProjects, useCatalogLabel } from './project-context'
import { useIssue } from './issue-context'
import { validKey } from './issue-model'
import { useDebounced, usePages, useSite } from './work-context'
import { useText } from './locale'
import { More, Problem } from './ui'
import { Loading } from './frame'

type Named = { id: string; name: string }
const words = {
  target: ['Проект назначения', 'Destination project'],
  choose: ['Выберите значение', 'Choose a value'],
  help: [
    'Подзадачи переедут вместе с родителем. Старые ключи сохранятся. Новые читатели не получат доступ.',
    'Subtasks move with the parent. Existing keys remain valid. No new readers will be added.',
  ],
  type: ['Тип', 'Type'],
  status: ['Статус', 'Status'],
  level: ['Видимость', 'Visibility'],
  field: ['Поле', 'Field'],
  component: ['Компонент', 'Component'],
  release: ['Версия', 'Release'],
  remove: ['Удалить значение', 'Drop value'],
  unassign: ['Снять исполнителей', 'Clear assignees'],
  standard: ['По умолчанию в проекте', 'Project default'],
  visible: ['Без ограничения', 'Unrestricted'],
  parent: ['Новый родитель', 'New parent'],
  detach: ['Оставьте поле пустым, чтобы отвязать от эпика.', 'Leave blank to detach from the epic.'],
  missing: ['Проверьте ключ и проект родителя.', 'Check the parent key and project.'],

  none: ['Нет других проектов, в которых можно создавать задачи.', 'No other projects allow issue creation.'],
} as const

export function moveParameters(form: FormData) {
  const map = (name: string) =>
    Object.fromEntries(
      [...form.entries()]
        .filter(([key]) => key.startsWith(name + '/'))
        .map(([key, value]) => [key.slice(name.length + 1), value === '-' ? null : String(value)]),
    )
  return {
    project_id: form.get('target'),
    type_map: map('type'),
    status_map: map('status'),
    security_map: map('level'),
    component_map: map('component'),
    release_map: map('release'),
    field_map: map('field'),
    default_security_level_id: form.get('restrict') || undefined,
    parent_id: form.has('parent') ? form.get('parent') || null : undefined,
    unassign: form.has('unassign'),
  }
}

function Parent({ project, required }: { project: string; required: boolean }) {
  const t = useText(words)
  const [key, change] = useState('')
  const current = key.trim().toUpperCase()
  const lookup = useDebounced(current, 240)
  const task = useIssue(lookup, !!lookup && validKey(lookup) && lookup === current)
  const found = lookup === current && task.data?.project_id === project ? task.data : null
  return (
    <label className="field">
      {t('parent')}
      <input
        className="control"
        required={required}
        placeholder="APP-12"
        value={key}
        onChange={(e) => change(e.target.value)}
        pattern={current && !found ? '^$' : undefined}
      />
      <input type="hidden" name="parent" value={found?.id ?? ''} />
      {!required && !current && <small>{t('detach')}</small>}
      {found ? (
        <small>
          {found.key} · {found.summary}
        </small>
      ) : (
        current &&
        lookup === current &&
        !task.isFetching && <small className="field-error">{t('missing')}</small>
      )}
    </label>
  )
}

type Props = { source: ProjectDetail; options: MoveOptions }
function Mapping({ source, options, target }: { target: ProjectDetail } & Props) {
  const t = useText(words),
    label = useCatalogLabel()
  const { key, api } = useSite()
  const path = '/projects/' + target.id
  const components = usePages<Component>(path + '/components?limit=100', !!options.components.length)
  const releases = usePages<Release>(path + '/releases?limit=100', !!options.releases.length)
  const levels = usePages<Named>(path + '/available-levels?limit=100')
  const types = source.types.filter((r) => options.types.includes(r.id))
  const statuses = source.statuses.filter((r) => options.statuses.includes(r.id))
  const [destinations, select] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      types.map((r) => [r.id, target.types.find((v) => v.level === r.level && v.code === r.code)?.id ?? '']),
    ),
  )
  const configs = useQueries({
    queries: (options.fields.length ? [...new Set(Object.values(destinations).filter(Boolean))] : []).map(
      (type) => {
        const url = path + '/configuration?type_id=' + type + '&operation=CREATE'
        return {
          queryKey: [...key, url, 0],
          queryFn: ({ signal }: { signal: AbortSignal }) => api.request<FieldConfiguration>(url, { signal }),
        }
      },
    ),
  })
  const fields = [
    ...new Map(
      configs
        .flatMap((c) => c.data?.fields ?? [])
        .filter((r) => r.writable)
        .map((r) => [r.id, r]),
    ).values(),
  ]
  const names: Record<string, string> = { [source.id]: source.key, [target.id]: target.key }
  for (const item of [...source.types, ...source.statuses, ...target.types, ...target.statuses])
    names[item.id] = label(item)
  for (const r of [
    ...levels.items,
    ...components.items,
    ...releases.items,
    ...options.components,
    ...options.releases,
    ...options.levels,
  ])
    names[r.id] = r.name
  for (const r of [...fields, ...options.fields]) names['cf[' + r.id + ']'] = r.name
  function mapping(
    kind: 'type' | 'status' | 'level' | 'component' | 'release' | 'field',
    row: Named,
    choices: Named[],
    fallback = '',
  ) {
    const allowDrop = kind === 'component' || kind === 'release' || kind === 'field'
    return (
      <label className="field" key={kind + row.id}>
        {t(kind)} · {row.name}
        <select
          required
          className="control"
          name={kind + '/' + row.id}
          key={kind === 'field' ? choices.map((c) => c.id).join() : row.id}
          defaultValue={fallback}
          onChange={
            kind === 'type' ? (e) => select({ ...destinations, [row.id]: e.target.value }) : undefined
          }
        >
          <option value="">{t('choose')}</option>
          {choices.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
          {allowDrop && <option value="-">{t('remove')}</option>}
        </select>
      </label>
    )
  }
  const failure = [levels, components, releases, ...configs].find((r) => r.isError)
  return (
    <>
      <input type="hidden" name="names" value={JSON.stringify(names)} />
      {types.map((r) =>
        mapping(
          'type',
          { id: r.id, name: label(r) },
          target.types.filter((v) => ordinaryType(v) && v.level === r.level).map((v) => ({ id: v.id, name: label(v) })),
          destinations[r.id],
        ),
      )}
      {statuses.map((r) =>
        mapping(
          'status',
          { id: r.id, name: label(r) },
          target.statuses.filter((v) => v.category === r.category).map((v) => ({ id: v.id, name: label(v) })),
          target.statuses.find((v) => v.category === r.category && v.code === r.code)?.id,
        ),
      )}
      {options.levels.map((r) => mapping('level', r, levels.items))}
      {options.unrestricted && levels.items.length > 0 && (
        <label className="field">
          {t('level')} · {t('visible')}
          <select className="control" name="restrict">
            <option value="">{t('standard')}</option>
            {levels.items.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <More list={levels} />
      {options.parent !== 'NONE' && <Parent project={target.id} required={options.parent === 'REQUIRED'} />}
      {options.fields.map((r) =>
        mapping(
          'field',
          r,
          fields.filter((v) => v.kind === r.kind),
          fields.find((v) => v.id === r.id)?.id,
        ),
      )}
      {options.components.map((r) =>
        mapping(
          'component',
          r,
          components.items.filter((v) => v.active),
        ),
      )}
      <More list={components} />
      {options.releases.map((r) =>
        mapping(
          'release',
          r,
          releases.items.filter((v) => !v.archived_at),
        ),
      )}
      <More list={releases} />
      {options.assigned && (
        <label className="switch">
          <input type="checkbox" name="unassign" />
          {t('unassign')}
        </label>
      )}
      {failure && <Problem reason={failure.error} />}
    </>
  )
}

export function MoveFields({ source, options }: Props) {
  const t = useText(words)
  const catalog = useProjects()
  const projects = catalog.items.filter(
    (r) => r.id !== source.id && !r.archived_at && r.permissions.includes('issue.create'),
  )
  const [id, choose] = useState('')
  const target = useProject(id || undefined)
  return (
    <>
      <p className="note">{t('help')}</p>
      <label className="field">
        {t('target')}
        <select
          required
          className="control"
          name="target"
          value={id}
          onChange={(e) => choose(e.target.value)}
        >
          <option value="">{t('choose')}</option>
          {projects.map((p) => (
            <option value={p.id} key={p.id}>
              {p.key} · {p.name}
            </option>
          ))}
        </select>
      </label>
      <More list={catalog} />
      {!projects.length && !catalog.hasNextPage && !catalog.isPending && <p>{t('none')}</p>}
      {id && target.isPending && <Loading />}
      {target.isError && <Problem reason={target.error} />}
      {target.data && <Mapping key={id} source={source} options={options} target={target.data} />}
    </>
  )
}
