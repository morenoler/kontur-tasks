import type {
  Goal,
  GoalInput,
  GoalLink,
  GoalLinkInput,
  Team,
  TeamInput,
} from '../../../packages/contracts/src/goals.js'

export const states = ['ON_TRACK', 'AT_RISK', 'OFF_TRACK', 'DONE'] as const
export function goalInitial(user: string, start: string, end: string, goal?: Goal, team?: Team) {
  return {
    name: goal?.name ?? '',
    description: goal?.description ?? '',
    owner_id: goal?.owner_id ?? user,
    team_id: goal?.team_id ?? team?.id ?? null,
    labels: goal?.labels ?? [],
    state: goal?.state ?? 'ON_TRACK',
    start_date: goal?.start_date ?? start,
    end_date: goal?.end_date ?? end,
    measured: !!goal?.unit,
    unit: goal?.unit ?? '',
    baseline: String(goal?.baseline ?? 0),
    target: String(goal?.target ?? ''),
    current: String(goal?.current ?? 0),
  }
}
export type GoalDraft = ReturnType<typeof goalInitial>
export function numberInput(value: string) {
  const input = value.trim().replace(',', '.')
  const n = Number(input)
  return /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(input) &&
    Number.isFinite(n) &&
    Math.abs(n) <= 1e15
    ? n
    : null
}
export function rawPercent(progress: number | null, locale: string) {
  if (progress === null) return '—'
  const percent = progress * 100
  // A tiny scale can produce a finite ratio close to Number.MAX_VALUE.
  return (
    (Number.isFinite(percent)
      ? percent.toLocaleString(locale, { maximumFractionDigits: 2 })
      : progress.toExponential(3).replace(/e([+-]?\d+)$/, (_, n) => 'e+' + (Number(n) + 2))) + '%'
  )
}
function changes<T extends TeamInput | GoalInput>(body: T, source?: T) {
  const patch: Partial<T> = { ...body }
  if (source)
    for (const key of Object.keys(body) as (keyof T)[]) {
      if (JSON.stringify(body[key]) === JSON.stringify(source[key])) delete patch[key]
    }
  return patch
}
export function validLabels(labels: string[]) {
  return (
    labels.length <= 50 &&
    labels.every((x) => x.length > 0 && x.length <= 100) &&
    new Set(labels.map((x) => x.toLowerCase())).size === labels.length
  )
}
export function goalSubmission(form: GoalDraft, goal?: Goal): Partial<GoalInput> | null {
  const { name, description, owner_id, team_id, state, start_date, end_date } = form
  const labels = form.labels.map((x) => x.trim()).filter(Boolean)
  const linked = goal?.links.find((link) => link.primary)
  if (!linked?.sync_name && (!name.trim() || name.trim().length > 255)) return null
  if (!linked?.sync_dates && (!start_date || !end_date || start_date > end_date)) return null
  if (!linked?.sync_labels && !validLabels(labels)) return null
  const [baseline, target, current] = [form.baseline, form.target, form.current].map(numberInput)
  if (form.measured && (!form.unit.trim() || baseline == null || target == null || current == null))
    return null
  const patch = changes<GoalInput>(
    {
      name: name.trim(),
      description: description.trim(),
      owner_id,
      team_id,
      state,
      labels,
      start_date,
      end_date,
      unit: form.measured ? form.unit.trim() : null,
      baseline: form.measured ? baseline : null,
      target: form.measured ? target : null,
      current: form.measured ? current : null,
    },
    goal,
  )
  if (linked?.sync_name) delete patch.name
  if (linked?.sync_dates) {
    delete patch.start_date
    delete patch.end_date
  }
  if (linked?.sync_labels) delete patch.labels
  return patch
}
export function moveOwner(users: string[], owner: string) {
  return [...new Set([...users, owner])]
}
export function teamSubmission(input: Required<TeamInput>, team?: Team) {
  const members = moveOwner(input.member_ids, input.owner_id)
  if (!input.name.trim() || members.length > 500) return null
  return changes<TeamInput>(
    { ...input, name: input.name.trim(), description: input.description.trim(), member_ids: members.sort() },
    team,
  )
}
export function setPrimary(links: GoalLink[], id: string | null) {
  return links.map((link) => {
    if (link.kind === 'EPIC' && link.target_id === id) return { ...link, primary: true }
    return { ...link, primary: false, sync_name: false, sync_dates: false, sync_labels: false }
  })
}
export function linkBody(links: GoalLink[]): GoalLinkInput[] {
  return links.map(({ kind, target_id, primary, sync_name, sync_dates, sync_labels }) => ({
    kind,
    target_id,
    primary,
    sync_name,
    sync_dates,
    sync_labels,
  }))
}
