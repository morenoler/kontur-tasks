import { expect, type Page } from '@playwright/test'
import type { AiSettings, AiPolicy } from '../../packages/contracts/src/ai-settings.js'
import { action } from './action.js'
import { btn, setup } from './m3-analytics-helpers.js'
export { action, btn, setup }
export const home = '/t/north/assistant'
export const apiSettings = '/organization/ai'
export const enabled = (project_id: string): AiPolicy => ({
  provider: 'OLLAMA',
  model: 'local-model:v1',
  project_ids: [project_id],
  field_types: [
    'SUMMARY',
    'DESCRIPTION',
    'STATUS',
    'DUE_DATE',
    'SHARED_COMMENTS',
    'HISTORY',
    'POINTS',
    'METRICS',
    'KNOWLEDGE',
  ],
  allowed_actions: ['CREATE', 'UPDATE', 'COMMENT', 'LINK'],
  allow_restricted: false,
  retention_hours: 24,
  daily_requests: 100,
  max_output_tokens: 4096,
  max_actions: 5,
  monthly_dialogs: 25,
  pricing: { currency: 'RUB', input_per_million: 2000, output_per_million: 3000 },
})
export type Workspace = Awaited<ReturnType<typeof setup>>
export async function configure(call: Workspace['call'], project_id?: string) {
  const before = await call<AiSettings>(apiSettings)
  if (!project_id && !before.enabled) return before
  return call<AiSettings>(
    apiSettings,
    'PUT',
    project_id ? { enabled: true, policy: enabled(project_id) } : { enabled: false },
    before.version,
  )
}
export async function openMode(page: Page, id: string, name: string) {
  await page.goto(home)
  const project = page.getByRole('combobox', { name: 'Проект', exact: true })
  await project.selectOption(id)
  await expect(project).toHaveValue(id)
  await btn(page, name).click()
}
export async function generate(page: Page, root: Page | ReturnType<Page['locator']> = page) {
  await action(page, btn(root, 'Подготовить предложения'), 'POST', '/ai/sessions', 201)
  await expect(root.getByRole('heading', { name: 'Предварительный просмотр' })).toBeVisible({
    timeout: 20000,
  })
}
