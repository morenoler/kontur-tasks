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
  'DISCOVERY',
] as const
export type ProjectTemplate = (typeof templates)[number]
export const projectKinds = ['SOFTWARE', 'BUSINESS', 'SERVICE', 'DISCOVERY'] as const
export type ProjectKind = (typeof projectKinds)[number]
export function dedicatedTemplate(kind: ProjectKind): ProjectTemplate | undefined {
  return kind === 'SERVICE' || kind === 'DISCOVERY' ? kind : undefined
}

export function compatibleTemplate(kind: ProjectKind, template: ProjectTemplate): boolean {
  const dedicated = dedicatedTemplate(kind)
  return dedicated ? template === dedicated : template !== 'SERVICE' && template !== 'DISCOVERY'
}

export const templateKinds: Partial<Record<ProjectTemplate, ProjectKind>> = {
  DISCOVERY: 'DISCOVERY',
  SERVICE: 'SERVICE',
  SCRUM: 'SOFTWARE',
  KANBAN: 'SOFTWARE',
  MARKETING: 'BUSINESS',
  RECRUITING: 'BUSINESS',
  PROCUREMENT: 'BUSINESS',
}
export const boardKinds = ['BASIC', 'SCRUM', 'KANBAN'] as const
export type BoardKind = (typeof boardKinds)[number]
