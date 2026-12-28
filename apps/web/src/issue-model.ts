import type { Issue, IssueDetail, IssueType, ProjectDetail, Status, Transition } from '../../../packages/contracts/src/types.js'

export interface IssueFields {
  summary: string
  description: string
  priority_id: string
  assignee_id: string | null
  reporter_id: string
  parent_id: string | null
  security_level_id: string | null
  start_date: string | null
  due_date: string | null
  points: number | null
  original_seconds: number | null
  remaining_seconds: number | null
  flagged: boolean
}

export type IssueField = keyof IssueFields
export const issueFields: readonly IssueField[] = [
  'summary', 'description', 'priority_id', 'assignee_id', 'reporter_id', 'parent_id', 'start_date', 'due_date',
  'points', 'original_seconds', 'remaining_seconds', 'flagged', 'security_level_id',
]
export type IssuePatch = Partial<IssueFields>
export type IssueCreate = IssuePatch & { type_id: string; summary: string }
export type MoveSubject = Pick<Issue, 'id' | 'key' | 'summary' | 'status' | 'version'>
export type NewIssue = {
  projectId?: string
  summary?: string
  parent?: Pick<Issue, 'id' | 'key' | 'summary' | 'type'>
  typeCode?: string
}

export function prepareFields(project: ProjectDetail, userId: string, initial?: NewIssue): IssueFields {
  return {
    summary: initial?.summary ?? '', description: '',
    priority_id: project.priorities.find(({ code }) => code === 'NORMAL')?.id ?? project.priorities[0]?.id ?? '',
    reporter_id: userId, assignee_id: null, parent_id: initial?.parent?.id ?? null,
    security_level_id: initial?.parent ? null : project.default_security_level_id ?? null,
    start_date: null, due_date: null, points: null, original_seconds: null, remaining_seconds: null, flagged: false,
  }
}

export function extractFields(item: IssueFields): IssueFields {
  return Object.fromEntries(issueFields.map((key) => [key, item[key]])) as unknown as IssueFields
}

export function changedFields(original: IssueFields, draft: IssueFields): IssuePatch {
  return Object.fromEntries(issueFields.filter((field) => original[field] !== draft[field])
    .map((field) => [field, draft[field]]))
}

export function createBody(typeId: string, baseline: IssueFields, draft: IssueFields): IssueCreate {
  return { ...changedFields(baseline, draft), summary: draft.summary.trim(), type_id: typeId }
}

export function isEpic(type?: Pick<IssueType, 'level'>) { return type?.level === 1 }
export function isSubtask(type?: Pick<IssueType, 'level'>) { return type?.level === -1 }

export function acceptsParent(type: Pick<IssueType, 'level'>, parent: Pick<IssueType, 'level'>) {
  if (isEpic(type) || isSubtask(parent)) return false
  return isSubtask(type) ? !isEpic(parent) : isEpic(parent)
}

export function defaultIssueType(types: IssueType[], options?: NewIssue) {
  const suitable = options?.parent ? types.filter((type) => acceptsParent(type, options.parent!.type)) : types
  const preferred = (options?.typeCode ?? 'TASK').toUpperCase()
  return suitable.find((type) => type.code.toUpperCase() === preferred) ?? suitable.find(type => type.level === 0) ?? suitable[0]
}

export function allowedParent(
  child: Pick<IssueDetail, 'id' | 'project_id' | 'type'>,
  parent: Pick<IssueDetail, 'id' | 'project_id' | 'type'>,
) {
  return child.id !== parent.id && child.project_id === parent.project_id && acceptsParent(child.type, parent.type)
}

export function validSummary(summary: string) {
  const length = Array.from(summary.trim()).length
  return length > 0 && length <= 255
}

export function validPeriod(start: string | null, due: string | null) {
  return !(start && due && start > due)
}

export function validKey(value: string) { return /^[A-Z][A-Z0-9]{1,9}-[1-9]\d*$/.test(value) }
export const issueRoute = (issueKey: string) => '/i/' + encodeURIComponent(issueKey)
export const issueResource = (key: string) => '/issues/by-key/' + encodeURIComponent(key.toUpperCase())

export function movesFor(transitions: Transition[], targets?: readonly string[]) {
  return targets ? transitions.filter((option) => targets.includes(option.to_status.id)) : transitions
}

export function needsResolution(transition: Pick<Transition, 'fields' | 'to_status'>) {
  return transition.fields.resolution_id?.required ?? transition.to_status.category === 'DONE'
}

export function transitionBody(transition: Transition, resolution: string, comment = '') {
  return {
    transition_id: transition.id,
    fields: needsResolution(transition) ? { resolution_id: resolution } : {},
    ...(comment.trim() ? { comment: comment.trim() } : {}),
  }
}

export function statusTone(status: Pick<Status, 'code' | 'category'>) {
  if (status.category === 'DONE') return 'done'
  if (status.code === 'REVIEW') return 'review'
  return status.category === 'IN_PROGRESS' ? 'progress' : 'todo'
}

export function secondsText(seconds: number | null, locale: 'ru' | 'en') {
  if (seconds === null) return ''
  const units = locale === 'ru' ? ['ч', 'м', 'с'] : ['h', 'm', 's']
  const values = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
  return values.map((value, index) => value ? String(value) + units[index] : '').filter(Boolean).join(' ') ||
    ('0' + units[1])
}

export function durationValue(input: string): number | null {
  const text = input.trim().toLocaleLowerCase().replace(/\s+/g, '')
  if (!text) return null
  const parsed = /^(?:(\d+)[hч])?(?:(\d+)[mм])?(?:(\d+)[sс])?$/.exec(text)
  const value = parsed
    ? Number(parsed[1] ?? 0) * 3600 + Number(parsed[2] ?? 0) * 60 + Number(parsed[3] ?? 0)
    : /^\d+$/.test(text) ? Number(text) * 60 : NaN
  return Number.isSafeInteger(value) ? value : NaN
}

export function todayAt(timezone: string, now = new Date()) {
  const date = new Intl.DateTimeFormat('sv-SE', {
    year: 'numeric', month: '2-digit', day: '2-digit', timeZone: timezone,
  })
  return date.format(now)
}
