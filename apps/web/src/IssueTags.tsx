import { useState } from 'react'
import { ChevronDown, ChevronUp, Plus, X } from 'lucide-react'
import type { IssueDetail } from '../../../packages/contracts/src/types.js'
import type { Component, ComponentRef } from '../../../packages/contracts/src/components.js'
import { componentText } from './component-text'
import { useText } from './locale'
import { More, Problem } from './ui'
import { usePages } from './work-context'
import './styles/components.css'

const same = (a: string[], b: string[]) => a.length === b.length && a.every((s, i) => s === b[i])
export function useTags(project: string, issue: IssueDetail | undefined, dirty: () => void) {
  const directory = usePages<Component>('/projects/' + project + '/components?limit=100')
  const [selected, setSelected] = useState<ComponentRef[]>(issue?.components ?? [])
  const [labels, setLabels] = useState(issue?.labels ?? [])
  const [draft, setDraft] = useState('')
  const [attempted, setAttempted] = useState(false)
  const tag = draft.trim().normalize('NFC')
  const error: 'badLabel' | 'duplicate' | null =
    /\s|\0/u.test(tag) || [...tag].length > 64
      ? 'badLabel'
      : tag && labels.some((s) => s.toLowerCase() === tag.toLowerCase())
        ? 'duplicate'
        : null
  const complete = tag && !error ? [...labels, tag] : labels
  const ids = selected.map((c) => c.id)
  const body = {
    ...(!same(complete, issue?.labels ?? []) ? { labels: complete } : {}),
    ...(!same(ids, issue?.components.map((c) => c.id) ?? []) ? { component_ids: ids } : {}),
  }
  function add() {
    if (!tag) return
    if (error) {
      setAttempted(true)
      return
    }
    setLabels(complete)
    setDraft('')
    setAttempted(false)
    dirty()
  }
  function move(index: number, by: number) {
    const next = [...selected]
    next.splice(index + by, 0, ...next.splice(index, 1))
    setSelected(next)
    dirty()
  }
  function choose(value: string) {
    const found = directory.items.find((item) => item.id === value && item.active)
    if (!found || ids.includes(value)) return
    setSelected([...selected, found])
    dirty()
  }
  return {
    directory,
    selected,
    labels,
    draft,
    body,
    error,
    attempted,
    add,
    move,
    choose,
    type: (text: string) => {
      setDraft(text)
      setAttempted(false)
      dirty()
    },
    available: directory.items.filter((row) => row.active && !ids.includes(row.id)),
    remove: (id: string) => {
      setSelected(selected.filter((c) => c.id !== id))
      dirty()
    },
    untag: (value: string) => {
      setLabels(labels.filter((v) => v !== value))
      dirty()
    },
  }
}
export type Tags = ReturnType<typeof useTags>
export function TagInputs({ tags, checked, creating }: { tags: Tags; checked: boolean; creating: boolean }) {
  const t = useText(componentText)
  const alert = tags.error && (checked || tags.attempted)
  return (
    <div className="issue-tag-controls">
      <div className="field">
        <label htmlFor="issue-labels">{t('labels')}</label>
        <div className="label-input">
          <input
            className="control"
            id="issue-labels"
            name="labels"
            value={tags.draft}
            aria-invalid={!!alert}
            aria-describedby="issue-label-help"
            autoComplete="off"
            onChange={(e) => tags.type(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault()
                tags.add()
              }
            }}
          />
          <button
            className="button"
            type="button"
            disabled={!tags.draft.trim()}
            aria-label={t('addLabel')}
            title={t('addLabel')}
            onClick={tags.add}
          >
            <Plus size={17} />
          </button>
        </div>
        <span className="field-hint" id="issue-label-help">
          {t('tagHint')}
        </span>
        {alert && tags.error && (
          <span className="note error" role="alert">
            {t(tags.error)}
          </span>
        )}
        {!!tags.labels.length && (
          <div className="tag-strip">
            {tags.labels.map((tag) => (
              <button
                type="button"
                className="issue-tag"
                key={tag}
                aria-label={t('remove') + ' · ' + tag}
                onClick={() => tags.untag(tag)}
              >
                {tag}
                <X size={13} />
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="field">
        <label htmlFor="issue-components">{t('components')}</label>
        <select
          className="control"
          id="issue-components"
          aria-label={t('add')}
          value=""
          disabled={!tags.available.length}
          onChange={(e) => tags.choose(e.target.value)}
        >
          <option value="">
            {t(tags.directory.isSuccess && !tags.directory.items.length ? 'empty' : 'pick')}
          </option>
          {tags.available.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        {tags.directory.isError && (
          <Problem reason={tags.directory.error} retry={() => void tags.directory.refetch()} />
        )}
        <More list={tags.directory} />
        {!!tags.selected.length && (
          <>
            {creating && <span className="field-hint">{t('autoHint')}</span>}
            <ol className="component-list">
              {tags.selected.map((c, i) => (
                <li key={c.id}>
                  <span className="muted">{i + 1}.</span>
                  <span className="component-name">
                    {c.name}
                    {!c.active && ' · ' + t('off')}
                  </span>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={t('previous') + ' · ' + c.name}
                    disabled={!i}
                    onClick={() => tags.move(i, -1)}
                  >
                    <ChevronUp size={15} />
                  </button>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={t('next') + ' · ' + c.name}
                    disabled={i === tags.selected.length - 1}
                    onClick={() => tags.move(i, 1)}
                  >
                    <ChevronDown size={15} />
                  </button>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={t('remove') + ' · ' + c.name}
                    onClick={() => tags.remove(c.id)}
                  >
                    <X size={15} />
                  </button>
                </li>
              ))}
            </ol>
          </>
        )}
      </div>
    </div>
  )
}

export function IssueTags({ issue }: { issue: IssueDetail }) {
  const t = useText(componentText)
  if (!issue.labels.length && !issue.components.length) return null
  return (
    <section aria-label={t('tags')} className="issue-tags">
      {!!issue.components.length && (
        <div className="tag-strip">
          <span className="small muted">{t('components')}</span>
          {issue.components.map((c) => (
            <span className="issue-tag component" key={c.id}>
              {c.name}
              {!c.active && ' · ' + t('off')}
            </span>
          ))}
        </div>
      )}
      {!!issue.labels.length && (
        <div className="tag-strip">
          <span className="small muted">{t('labels')}</span>
          {issue.labels.map((tag) => (
            <span className="issue-tag" key={tag}>
              {tag}
            </span>
          ))}
        </div>
      )}
    </section>
  )
}
