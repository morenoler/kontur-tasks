export const sections = ['home', 'search', 'favorites', 'projects'] as const
const baseViews = ['summary', 'board', 'list', 'releases', 'calendar', 'timeline'] as const
export const projectViews = [...baseViews, 'backlog', 'reports'] as const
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
    new Set(value).size === value.length &&
    value.every((item) => projectViews.includes(item)) &&
    baseViews.slice(0, value.length).every((item) => value.includes(item))
  )
}
export function projectOrder(value: unknown): ProjectView[] {
  return validProjectOrder(value)
    ? [...value, ...projectViews.filter((view) => !value.includes(view))]
    : [...projectViews]
}

export type ProjectSections = { backlog: boolean; reports: boolean }
export function viewEnabled(view: ProjectView, enabled: ProjectSections) {
  return view !== 'backlog' && view !== 'reports' ? true : enabled[view]
}

// Moving enabled tabs should leave the slots for temporarily unavailable
// features in place, ready for the next change to the board or profile.
export function reorderVisible(tabs: ProjectView[], visible: ProjectView[], enabled: ProjectSections) {
  const before = tabs.filter((tab) => viewEnabled(tab, enabled))
  if (before.length !== visible.length || before.some((tab) => !visible.includes(tab))) return [...tabs]
  let index = 0
  return tabs.map((tab) => (viewEnabled(tab, enabled) ? visible[index++]! : tab))
}
export function safeView(value: unknown): ProjectView {
  return projectViews.find((view) => view === value) ?? 'summary'
}
