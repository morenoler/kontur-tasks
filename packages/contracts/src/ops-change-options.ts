export const changeRisks = ['LOW', 'MEDIUM', 'HIGH'] as const
export const changeStates = ['PENDING', 'REJECTED', 'RESERVED', 'RUNNING', 'VERIFIED', 'ROLLED_BACK'] as const
export const changeOutcomes = ['VERIFIED', 'ROLLED_BACK'] as const
export const changeDecisions = ['APPROVE', 'REJECT'] as const
export const gateReasons = [
  'APPROVED',
  'NOT_RESERVED',
  'ALREADY_STARTED',
  'APPROVALS_INVALID',
  'ENVIRONMENT_MISMATCH',
  'ARTIFACT_MISMATCH',
  'TOO_EARLY',
  'EXPIRED',
  'CHECK_FAILED',
] as const
export const environmentPattern = /^[a-z0-9][a-z0-9._-]{0,62}$/
export const artifactPattern = /^[^\s\p{Cc}]{1,512}$/u
export function requiredApprovals(risk: (typeof changeRisks)[number]) {
  return risk === 'HIGH' ? 2 : 1
}
