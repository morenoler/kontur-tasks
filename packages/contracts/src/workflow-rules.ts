import { z } from 'zod'
import { id } from './base.js'
import { fieldValue } from './fields.js'
import { projectActions } from './project-actions.js'
import { projectRole } from './projects.js'

// Only explicitly supported instructions are valid. No expressions, dynamic
// property paths or executable values are accepted from workflow editors.
export const builtInFields = [
  'assignee_id',
  'description',
  'due_date',
  'start_date',
  'points',
  'original_seconds',
  'remaining_seconds',
] as const
export const condition = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('permission'), action: z.enum(projectActions) }),
  z.strictObject({ op: z.literal('role'), role: projectRole }),
  z.strictObject({ op: z.literal('assigned_to_me') }),
  z.strictObject({ op: z.literal('children_done') }),
  z.strictObject({ op: z.literal('has_field'), field: z.union([z.enum(builtInFields), id]) }),
])
export const assignment = z.strictObject({ op: z.literal('assign'), to: z.enum(['current', 'reporter']) })
export const action = z.discriminatedUnion('op', [
  assignment,
  z.strictObject({ op: z.literal('flag'), value: z.boolean() }),
  z.strictObject({ op: z.literal('set'), field_id: id, value: fieldValue }),
  z.strictObject({ op: z.literal('notify'), to: z.enum(['reporter', 'creator', 'assignee']) }),
])
export const conditions = z.strictObject({ version: z.literal(1), all: z.array(condition).max(32) })
export const actions = z.strictObject({
  version: z.literal(1),
  items: z
    .array(action)
    .max(32)
    .refine((items) => {
      const keys = items.map((a) =>
        a.op === 'set' ? a.field_id : a.op === 'notify' ? a.op + ':' + a.to : a.op,
      )
      return new Set(keys).size === keys.length
    }),
})
export type Condition = z.infer<typeof condition>
export type Assignment = z.infer<typeof assignment>
export type WorkflowAction = z.infer<typeof action>
