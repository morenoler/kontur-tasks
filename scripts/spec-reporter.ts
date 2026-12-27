import { relative, sep } from 'node:path'
import type { TestEvent } from 'node:test/reporters'

/** Only finished test cases are evidence. Do not retain console output or environment data. */
export default async function* reporter(source: AsyncIterable<TestEvent>) {
  const tests: { file: string; name: string }[] = []
  let failed = false
  let finished = false
  for await (const event of source) {
    if (event.type === 'test:summary') {
      if (!event.data.success) failed = true
      if (!event.data.file) finished = true
    }
    if (event.type === 'test:interrupted') failed = true
    if (event.type === 'test:fail' && !event.data.todo) failed = true
    if (event.type !== 'test:pass') continue
    const { file, name, details, skip, todo } = event.data
    if (skip || todo || !file || details.type !== 'test') continue
    tests.push({ file: relative(process.cwd(), file).split(sep).join('/'), name })
  }
  tests.sort((a, b) => a.file.localeCompare(b.file) || a.name.localeCompare(b.name))
  yield JSON.stringify({ success: finished && !failed, finished_at: new Date().toISOString(), tests }) + '\n'
}
