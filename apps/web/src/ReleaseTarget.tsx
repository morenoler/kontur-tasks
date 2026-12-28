import type { Release } from '../../../packages/contracts/src/releases.js'
import { useText } from './locale'
import { releaseText } from './release-text'
import { More, Problem } from './ui'
import { usePages } from './work-context'

export function useTargets(project: string, enabled = true) {
  return usePages<Release>('/projects/' + project + '/releases?state=PLANNED&limit=100', enabled)
}
export function Target({
  list,
  id,
  value,
  change,
  disabled,
}: {
  list: ReturnType<typeof useTargets>
  id: string
  value: Release | null
  disabled?: boolean
  change: (r: Release | null) => void
}) {
  const t = useText(releaseText)
  const choices = list.items.filter((r) => r.id !== id)
  return (
    <>
      <label className="field">
        {t('selectTarget')}
        <select
          className="control"
          value={value?.id ?? ''}
          disabled={disabled || list.isPending || list.isError}
          required
          onChange={(e) => change(choices.find((r) => r.id === e.target.value) ?? null)}
        >
          <option value="">{t('choose')}</option>
          {choices.map((r) => (
            <option value={r.id} key={r.id}>
              {r.name}
            </option>
          ))}
        </select>
      </label>
      {list.isSuccess && !choices.length && !list.hasNextPage && (
        <p className="small muted">{t('missingTarget')}</p>
      )}
      {list.isError && <Problem reason={list.error} retry={() => void list.refetch()} />}
      <More list={list} />
    </>
  )
}
