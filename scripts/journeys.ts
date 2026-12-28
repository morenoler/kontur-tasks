import { z } from 'zod'
import { testIds } from './spec-index.js'

const stories = {
  'AC-Q2-01': { milestone: 'M1', files: ['q2-01'] },
  'AC-Q2-02': { milestone: 'M2', files: ['m2-approvals'] },
  'AC-Q2-03': { milestone: 'M3', files: ['q2-03'] },
  'AC-Q2-04': { milestone: 'M4', files: ['m4-plans'] },
  'AC-Q2-05': { milestone: 'M5', files: ['m5-assets'] },
  'AC-Q2-06': { milestone: 'M5', files: ['q2-06'] },
  'AC-Q2-07': { milestone: 'M6', files: ['m6-journey'] },
  'AC-Q2-08': { milestone: 'M6', files: ['m6-ai-agent', 'm6-dialogues'] },
} as const

export type Story = keyof typeof stories
export type Viewport = 'desktop' | 'mobile'
export type Run = { milestone: string; story?: Story; viewport?: Viewport; grep?: string }

export function selectStories(requested: string[] = []): Story[] {
  const ids = Object.keys(stories) as Story[]
  if (!requested.length) return ids
  const result = ids.filter((id) => requested.includes(id))
  if (result.length !== requested.length)
    throw new Error('Укажите уникальные номера историй от AC-Q2-01 до AC-Q2-08.')
  return result
}

export function storyRuns(ids: Story[]) {
  const result: Run[] = []
  for (const story of ids) {
    const { milestone } = stories[story]
    // Both SHOP examples require a pristine counter at 42. Give each viewport
    // its own DB rather than rewinding shared fixtures or overwriting an issue.
    if (story === 'AC-Q2-01' || story === 'AC-Q2-03') {
      for (const viewport of ['desktop', 'mobile'] as const) result.push({ milestone, story, viewport })
    } else result.push({ milestone, story })
  }
  return result
}

const observation = z.strictObject({
  story: z.string(),
  viewport: z.enum(['desktop', 'mobile']),
  file: z.string().regex(/^tests\/e2e\/[a-z0-9-]+\.spec\.ts$/),
  name: z.string().min(1),
  duration_ms: z.number().int().nonnegative(),
})
export type Observation = z.infer<typeof observation>

export function checkObservations(ids: Story[], input: unknown) {
  if (!ids.length || new Set(ids).size !== ids.length) throw new Error('Пустой или повторный набор историй.')
  const evidence = z.array(observation).parse(input)
  const seen = new Set<string>()
  for (const row of evidence) {
    const signature = [row.story, row.viewport, row.file, row.name].join('#')
    const id = ids.find((item) => row.story === item)
    if (
      !id ||
      !stories[id].files.some((file) => row.file === 'tests/e2e/' + file + '.spec.ts') ||
      !testIds(row.name).includes(row.story) ||
      seen.has(signature)
    )
      throw new Error('Несогласованные результаты проверки Q2.')
    seen.add(signature)
  }
  for (const id of ids) {
    const tests = (viewport: Viewport) =>
      evidence
        .filter((row) => row.story === id && row.viewport === viewport)
        .map((row) => row.file + '#' + row.name)
        .sort()
    const desktop = tests('desktop')
    if (!desktop.length || JSON.stringify(desktop) !== JSON.stringify(tests('mobile')))
      throw new Error('Проверьте оба размера экрана для ' + id)
    for (const file of stories[id].files) {
      if (!desktop.some((test) => test.startsWith('tests/e2e/' + file + '.spec.ts#')))
        throw new Error('Нет результата ' + file + ' для ' + id)
    }
  }
  return evidence
}
