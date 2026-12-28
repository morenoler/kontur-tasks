import type { AiCommand } from '../../contracts/src/ai-options.js'
import type { AiPolicy } from '../../contracts/src/ai-settings.js'

export const commandGrants: Record<AiCommand, string> = {
  CREATE: 'issue.create',
  UPDATE: 'issue.edit',
  COMMENT: 'comment.shared',
  LINK: 'issue.link',
}
export const writableFields = {
  summary: 'SUMMARY',
  description: 'DESCRIPTION',
  points: 'POINTS',
  due_date: 'DUE_DATE',
} as const

// Shared replies to customers must use the dedicated portal workflow.
export function permittedCommands(policy: AiPolicy, kind: string, grants: string[]) {
  const fields = policy.field_types
  return policy.allowed_actions.filter((command) => {
    if (!grants.includes(commandGrants[command])) return false
    if (command === 'CREATE') return fields.includes('SUMMARY')
    if (command === 'UPDATE') return Object.values(writableFields).some((field) => fields.includes(field))
    if (command === 'COMMENT') return kind !== 'SERVICE' && fields.includes('SHARED_COMMENTS')
    return true
  })
}
