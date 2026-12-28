import type { AiField, AiMode } from '../../../packages/contracts/src/ai-options.js'
import type { AiOptions } from '../../../packages/contracts/src/ai-settings.js'
import type { AiAction, AiValues } from '../../../packages/contracts/src/ai-model.js'
import type { aiText } from './ai-text'

export const aiLabels = {
  SUMMARY: 'fieldSummary',
  DESCRIPTION: 'fieldDescription',
  STATUS: 'status',
  POINTS: 'fieldPoints',
  DUE_DATE: 'fieldDue',
  SHARED_COMMENTS: 'sharedComments',
  HISTORY: 'historyEvents',
  METRICS: 'metrics',
  KNOWLEDGE: 'knowledge',
} as const satisfies Record<AiField, keyof typeof aiText>
export const aiValueLabels = {
  summary: 'fieldSummary',
  description: 'fieldDescription',
  points: 'fieldPoints',
  due_date: 'fieldDue',
} as const satisfies Record<keyof AiValues, keyof typeof aiText>
export type AiProject = AiOptions['projects'][number]
export const aiSessions = '/ai/sessions'
export const aiRoute = (id: string) => aiSessions + '/' + encodeURIComponent(id)
export const aiPage = (id?: string) => '/assistant' + (id ? '/' + encodeURIComponent(id) : '')
export const aiOptions = '/ai/options'
export const isPending = (state: string) => state === 'CREATED' || state === 'RUNNING'
export const aiModeLabels = {
  NOTES: 'hintNOTES',
  SEARCH: 'hintSEARCH',
  EDITOR: 'hintEDITOR',
  SUMMARY: 'hintSUMMARY',
  AGENT: 'hintAGENT',
} as const
export function canUse(mode: AiMode, fields: AiField[], project: AiProject) {
  switch (mode) {
    case 'NOTES':
      return project.commands.includes('CREATE')
    case 'AGENT':
      return project.commands.length > 0 && fields.some((f) => f !== 'KNOWLEDGE')
    case 'EDITOR':
      return fields.includes('SUMMARY') || fields.includes('DESCRIPTION')
    case 'SUMMARY':
      return fields.some((f) => f !== 'KNOWLEDGE')
    case 'SEARCH':
      return fields.some((f) => ['STATUS', 'SUMMARY', 'DUE_DATE', 'POINTS'].includes(f))
  }
}
export function missingParent(actions: AiAction[], ids: string[]) {
  const selected = actions.filter((a) => ids.includes(a.id))
  const created = new Set(selected.flatMap((a) => (a.kind === 'CREATE' ? [a.ref] : [])))
  return selected.some((a) => a.kind === 'CREATE' && a.parent_ref && !created.has(a.parent_ref))
}

export type TextRange = { start: number; end: number }
export function selectedText(value: string, range: TextRange) {
  return value.slice(range.start, range.end)
}
export function replaceSelection(value: string, range: TextRange, text: string) {
  return value.slice(0, range.start) + text + value.slice(range.end)
}
export function displayLabel(key: string): keyof typeof aiText | undefined {
  if (
    [
      'CONTENT_OMITTED',
      'NO_METRICS',
      'NO_SOURCES',
      'INSUFFICIENT_DATA',
      'NOTES',
      'EDITOR',
      'SEARCH',
      'SUMMARY',
      'AGENT',
      'CREATE',
      'UPDATE',
      'LINK',
      'COMMENT',
      'INSERT',
      'QUERY',
      'DRAFT',
    ].includes(key)
  )
    return key as keyof typeof aiText
  return undefined
}
