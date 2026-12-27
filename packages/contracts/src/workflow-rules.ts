import { z } from 'zod'
import { projectActions } from './project-actions.js'

// Only explicitly supported instructions are valid. No expressions, dynamic
// property paths or executable values are accepted from workflow editors.
export const condition = z.strictObject({ op: z.literal('permission'), action: z.enum(projectActions) })
export const assignment = z.strictObject({ op: z.literal('assign'), to: z.literal('current') })
export const conditions = z.strictObject({ version: z.literal(1), all: z.array(condition).max(32) })
export const actions = z.strictObject({ version: z.literal(1), items: z.array(assignment).max(1) })
export type Condition = z.infer<typeof condition>
export type Assignment = z.infer<typeof assignment>
