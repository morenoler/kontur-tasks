export const slaMetrics = ['FIRST_RESPONSE', 'RESOLUTION'] as const
export const slaStates = ['RUNNING', 'PAUSED', 'COMPLETED'] as const
export const slaEvents = ['CREATED', 'REOPENED', 'DONE', 'AGENT_REPLIED'] as const
export const queueColumns = [
  'key',
  'summary',
  'status',
  'priority',
  'assignee',
  'channel',
  'created',
  'updated',
  'FIRST_RESPONSE',
  'RESOLUTION',
] as const
export const queueSorts = [
  'sla',
  'key',
  'summary',
  'priority',
  'status',
  'created',
  'updated',
  'assignee',
  'jql',
] as const

export type SlaMetric = (typeof slaMetrics)[number]
export type QueueColumn = (typeof queueColumns)[number]
export type QueueSort = (typeof queueSorts)[number]
