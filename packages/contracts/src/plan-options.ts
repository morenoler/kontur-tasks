export const planColumns = [
  'KEY',
  'SUMMARY',
  'TEAM',
  'DATES',
  'PRIORITY',
  'ESTIMATE',
  'DEPENDENCIES',
  'STATUS',
] as const
export const allocationKinds = ['WORK', 'LEAVE', 'OTHER'] as const
export const planLevels = [2, 1, 0, -1] as const
export const planSources = ['PROJECT', 'BOARD', 'FILTER'] as const
export const planUnits = ['POINTS', 'SECONDS'] as const
export const planWarnings = [
  'DEPENDENCY_VIOLATION',
  'INCOMPLETE',
  'NO_TEAM',
  'NO_ESTIMATE',
  'NO_CAPACITY',
  'NO_PREDECESSOR_DATE',
  'NO_SUCCESSOR_DATE',
  'DEPENDENCY_SKIPPED',
  'LOCKED_OUTSIDE_PERIOD',
  'TEAM_OVERLOAD',
  'PERSON_OVERLOAD',
  'STALE',
  'CYCLE',
] as const
export const baseWeekSeconds = 144000
export const baseDaySeconds = 28800
export const allocationHeader = 'user_id,week_start,issue_id,kind,seconds,percent,days'
