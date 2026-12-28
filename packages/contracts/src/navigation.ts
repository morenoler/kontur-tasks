export const sections = ['home', 'search', 'favorites', 'projects'] as const
export const projectViews = ['summary', 'board', 'list', 'releases', 'calendar', 'timeline'] as const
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

// Complete older, valid layouts without losing a user's saved tab order.
export function validProjectOrder(value: unknown): value is ProjectView[] {
  return (
    Array.isArray(value) &&
    value.length >= 3 &&
    value.length <= projectViews.length &&
    projectViews.slice(0, value.length).every((item) => value.includes(item))
  )
}
export function projectOrder(value: unknown): ProjectView[] {
  return validProjectOrder(value) ? [...value, ...projectViews.slice(value.length)] : [...projectViews]
}
export function safeView(value: unknown): ProjectView {
  return projectViews.find((view) => view === value) ?? 'summary'
}
