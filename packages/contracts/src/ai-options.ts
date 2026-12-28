// Public identifiers only. Provider URLs and credentials never cross the API boundary.
export const aiFields = [
  'SUMMARY',
  'DESCRIPTION',
  'STATUS',
  'POINTS',
  'DUE_DATE',
  'SHARED_COMMENTS',
  'HISTORY',
  'METRICS',
  'KNOWLEDGE',
] as const
export const aiCommands = ['CREATE', 'UPDATE', 'COMMENT', 'LINK'] as const
export const aiModes = ['NOTES', 'SEARCH', 'EDITOR', 'SUMMARY', 'AGENT'] as const
export const aiStates = ['CREATED', 'RUNNING', 'AWAITING_REVIEW', 'APPLIED', 'CANCELLED', 'FAILED'] as const
export const aiEditorTasks = ['REWRITE', 'ACCEPTANCE', 'TESTS', 'DECOMPOSE'] as const
export type AiField = (typeof aiFields)[number]
export type AiCommand = (typeof aiCommands)[number]
export type AiMode = (typeof aiModes)[number]
export type AiState = (typeof aiStates)[number]
