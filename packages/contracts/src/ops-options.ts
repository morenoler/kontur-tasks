export const serviceCriticality = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const
export const escalationSteps = ['ON_CALL', 'BACKUP', 'OWNER'] as const
export const escalationResults = ['PENDING', 'SENT', 'BLOCKED', 'CANCELLED'] as const
export const defaultEscalation = { backup_after_seconds: 300, owner_after_seconds: 600 } as const
export type ServiceCriticality = (typeof serviceCriticality)[number]
export type EscalationStep = (typeof escalationSteps)[number]
export const operationalTypes = ['INCIDENT', 'PROBLEM', 'CHANGE']
export const ordinaryType = (type: { code: string }) => !operationalTypes.includes(type.code)
export const ordinaryStatus = (s: { code: string }) => !/^(?:INCIDENT|PROBLEM|CHANGE)_/.test(s.code)
