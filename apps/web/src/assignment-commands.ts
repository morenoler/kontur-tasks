import { useMemo, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { AllocationResult, PlanAllocation, Scenario } from '../../../packages/contracts/src/plans.js'
import { failure } from './identity'
import { useText } from './locale'
import { usePlan, usePlanRefresh } from './plan-data'
import { planText } from './plan-text'
import { useCommand, useSite } from './work-context'
import { reviewAllocations } from './allocation-review'

export function useAssignments(upload: boolean, rows: PlanAllocation[], csv: string, close: () => void) {
  const t = useText(planText)
  const { scenario } = usePlan()
  const [initial] = useState(scenario)
  const [base, setBase] = useState(initial)
  const { notify, api, key } = useSite()
  const client = useQueryClient()
  const refresh = usePlanRefresh()
  const [checked, reviewed] = useState<AllocationResult>()
  const [confirm, toggle] = useState(false)
  const [loading, load] = useState(false)
  const [loadError, report] = useState<unknown>()
  const resource = '/scenarios/' + initial.id
  async function saved() {
    await refresh()
    close()
    notify(t('saved'))
  }
  const save = useCommand<Scenario>(saved)
  const step = useCommand<AllocationResult>(async (next) => {
    if (next.applied) return saved()
    reviewed(next)
    toggle(false)
  })
  const review = useMemo(
    () =>
      checked?.valid &&
      !checked.applied &&
      checked.version === base.version &&
      checked.preview?.length === checked.count
        ? reviewAllocations(base.allocations, checked.preview)
        : undefined,
    [checked, base],
  )
  const error = step.error ?? save.error
  const stale = failure(error).status === 412
  const busy = loading || step.isPending || save.isPending
  const updated = base.version !== initial.version
  const confirmation = upload || updated || !rows.length
  const ready = !!review?.affected.length && (!confirmation || confirm) && !busy && !stale
  function reset() {
    reviewed(undefined)
    report(undefined)
    toggle(false)
    step.reset()
    save.reset()
  }
  function preview(version = base.version) {
    reset()
    if (!upload && !rows.length) {
      reviewed({ valid: true, applied: false, version, count: 0, errors: [], preview: [] })
      return
    }
    step.mutate({
      path: resource + '/allocations/import',
      options: { method: 'POST', version, body: { csv, dry_run: true, include_preview: true } },
    })
  }
  async function latest() {
    if (busy || !stale) return
    load(true)
    toggle(false)
    report(undefined)
    try {
      const current = await api.request<Scenario>(resource)
      client.setQueryData<Scenario>([...key, resource], (old) =>
        old && old.version > current.version ? old : current,
      )
      setBase(current)
      preview(current.version)
    } catch (reason) {
      report(reason)
    } finally {
      load(false)
    }
  }
  function apply() {
    if (!ready) return
    if (upload) {
      step.mutate({
        path: resource + '/allocations/import',
        options: { method: 'POST', version: base.version, body: { csv, dry_run: false } },
      })
    } else {
      save.mutate({
        path: resource,
        options: { method: 'PATCH', version: base.version, body: { allocations: rows } },
      })
    }
  }
  return {
    base,
    confirmation,
    confirm,
    toggle,
    busy,
    updated,
    error: loadError ?? error,
    stale,
    ready,
    checked,
    review,
    preview,
    apply,
    latest,
    reset,
  }
}
