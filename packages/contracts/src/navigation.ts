export const sections = ['home', 'search', 'favorites', 'projects'] as const
export const projectViews = ['summary', 'board', 'list'] as const
export type SectionName = (typeof sections)[number]
export type ProjectView = (typeof projectViews)[number]
export type ProjectNavigation = { tabs: ProjectView[]; start_view: ProjectView }
export type QuietHours = { start: string; end: string }

// Existing projects can still have the original two-tab board/issues setting.
// Unknown entries from older or newer clients cannot turn into menu routes.
export function safeOrder<T extends string>(value: unknown, defaults: readonly T[]): T[] {
  if (
    Array.isArray(value) &&
    value.length === defaults.length &&
    defaults.every((item) => value.includes(item))
  )
    return [...value]
  return [...defaults]
}

export function safeView(value: unknown): ProjectView {
  return projectViews.find((view) => view === value) ?? 'summary'
}
