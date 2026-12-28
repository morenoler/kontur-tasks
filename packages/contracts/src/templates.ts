export const templates = [
  'STANDARD',
  'CLASSIC',
  'BLANK',
  'SCRUM',
  'KANBAN',
  'MARKETING',
  'RECRUITING',
  'PROCUREMENT',
  'SERVICE',
] as const
export type ProjectTemplate = (typeof templates)[number]
export const templateKinds: Partial<Record<ProjectTemplate, 'SOFTWARE' | 'BUSINESS' | 'SERVICE'>> = {
  SERVICE: 'SERVICE',
  SCRUM: 'SOFTWARE',
  KANBAN: 'SOFTWARE',
  MARKETING: 'BUSINESS',
  RECRUITING: 'BUSINESS',
  PROCUREMENT: 'BUSINESS',
}
export const boardKinds = ['BASIC', 'SCRUM', 'KANBAN'] as const
export type BoardKind = (typeof boardKinds)[number]
