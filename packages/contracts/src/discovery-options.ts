export const ideaStages = ['NEW', 'EVALUATING', 'SELECTED', 'DELIVERING', 'MEASURED', 'REJECTED'] as const
export const layouts = ['LIST', 'MATRIX', 'STAGES', 'TIMELINE'] as const
export const ideaOrders = ['RICE', 'MANUAL', 'DATE'] as const
export const impacts = [0.25, 0.5, 1, 2, 3] as const
export const fieldKinds = ['TEXT', 'NUMBER', 'DATE', 'BOOLEAN', 'CHOICE'] as const
export type IdeaStage = (typeof ideaStages)[number]
export type DiscoveryLayout = (typeof layouts)[number]
export const ideaTransitions: Record<IdeaStage, readonly IdeaStage[]> = {
  NEW: ['EVALUATING', 'REJECTED'],
  EVALUATING: ['SELECTED', 'REJECTED'],
  SELECTED: ['DELIVERING', 'EVALUATING', 'REJECTED'],
  DELIVERING: ['MEASURED'],
  MEASURED: [],
  REJECTED: ['EVALUATING'],
}

export const ideaEvents = [
  'created',
  'updated',
  'stage_changed',
  'voted',
  'vote_removed',
  'commented',
  'observed',
  'solution_added',
  'solution_removed',
  'delivery_added',
  'delivery_removed',
  'signal_added',
  'signal_removed',
] as const
