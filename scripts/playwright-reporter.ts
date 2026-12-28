import type { Reporter, TestCase, TestResult, FullResult } from '@playwright/test/reporter'
import { mkdirSync, writeFileSync } from 'node:fs'
import { relative, sep } from 'node:path'

/** Public test titles only. Snapshots and traces can contain personal data. */
export default class Evidence implements Reporter {
  readonly passed = new Map<string, { file: string; name: string }>()
  readonly observations: {
    story: string
    viewport: string
    file: string
    name: string
    duration_ms: number
  }[] = []
  failed = false
  onTestEnd(test: TestCase, result: TestResult) {
    if (result.status !== 'passed') {
      this.failed = true
      return
    }
    const file = relative(process.cwd(), test.location.file).split(sep).join('/')
    if (process.env.KONTUR_STORY)
      this.observations.push({
        story: process.env.KONTUR_STORY,
        viewport: test.parent.project()?.name ?? '',
        file,
        name: test.title,
        duration_ms: result.duration,
      })
    this.passed.set(file + '#' + test.title, { file, name: test.title })
  }
  onEnd(result: FullResult) {
    if (process.env.KONTUR_STORY) {
      const key = process.env.KONTUR_STORY_RUN ?? ''
      if (this.failed || result.status !== 'passed' || !/^[a-f0-9-]{36}$/.test(key)) return
      mkdirSync('test-results/evidence', { recursive: true })
      writeFileSync('test-results/evidence/' + key + '.json', JSON.stringify(this.observations))
      return
    }
    if (process.env.KONTUR_FILTERED === 'yes') return
    const name = [process.env.KONTUR_MILESTONE, process.env.KONTUR_BROWSER].join('-').toLowerCase()
    if (!/^m[0-6]-(chromium|webkit|firefox)$/.test(name)) return
    mkdirSync('test-results/evidence', { recursive: true })
    writeFileSync(
      'test-results/evidence/' + name + '.json',
      JSON.stringify({
        success: !this.failed && result.status === 'passed' && this.passed.size > 0,
        finished_at: new Date().toISOString(),
        tests: [...this.passed.values()],
      }) + '\n',
    )
  }
}
