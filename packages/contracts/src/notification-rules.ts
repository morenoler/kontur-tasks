export const notificationEvents = [
  'CREATED',
  'UPDATED',
  'TRANSITIONED',
  'COMMENTED',
  'LINKED',
  'WORKLOGGED',
  'ATTACHED',
] as const
export const recipientGroups = ['ASSIGNEE', 'REPORTER', 'CREATOR', 'PARTICIPANTS', 'APPROVERS'] as const
export type NotificationEvent = (typeof notificationEvents)[number]
export type RecipientGroup = (typeof recipientGroups)[number]
export type NotificationRules = Partial<Record<NotificationEvent, RecipientGroup[]>>

export function readRules(value: unknown): NotificationRules {
  if (!value || typeof value !== 'object') return {}
  const rules: NotificationRules = {}
  for (const event of notificationEvents) {
    const groups = (value as Record<string, unknown>)[event]
    if (Array.isArray(groups) && groups.length)
      rules[event] = recipientGroups.filter((group) => groups.includes(group))
  }
  return rules
}
