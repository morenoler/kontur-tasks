import type { ViewLayout } from './views.js'
export const viewColumns = [
  'key',
  'summary',
  'type',
  'assignee',
  'status',
  'priority',
  'start_date',
  'due_date',
  'points',
] as const
export const viewKinds = ['LIST', 'SUMMARY', 'CALENDAR', 'TIMELINE'] as const
export const viewGroups = ['NONE', 'ASSIGNEE', 'STATUS', 'CATEGORY', 'PRIORITY'] as const
export const viewSorts = ['FILTER', 'KEY', 'SUMMARY', 'PRIORITY', 'START', 'DUE', 'UPDATED'] as const
export const defaultLayout: ViewLayout = {
  columns: ['key', 'summary', 'assignee', 'status', 'priority', 'start_date', 'due_date'],
  sort_by: 'FILTER',
  group_by: 'NONE',
  direction: 'ASC',
  releases: false,
  sprints: false,
}
