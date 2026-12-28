import { spawn } from 'node:child_process'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'
import type { TestEvent } from 'node:test/reporters'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import ts from 'typescript'

/**
 * Q1-08. Measure all shipped server sources on every run, even in a shallow checkout.
 * No tagged requirement, acceptance flag or external coverage database is consulted.
 */
const roots = [
  'apps/api/src',
  'apps/worker/src',
  'packages/adapters/src',
  'packages/contracts/src',
  'packages/db/src',
  'packages/domain/src',
] as const
const required = { lines: 80, branches: 90 } as const
const domain = (names: string[]) => names.map((name) => 'packages/domain/src/' + name + '.ts')
const critical = {
  B1: [
    ...domain([
      'access',
      'bootstrap',
      'context',
      'form-access',
      'invitations',
      'members',
      'password',
      'permissions',
      'policy',
      'organization-policy',
      'recovery',
      'session',
    ]),
    'apps/api/src/identity.ts',
    'apps/api/src/access.ts',
    'apps/api/src/forms.ts',
    'apps/api/src/form-gate.ts',
  ],
  B3: [
    ...domain([
      'transitions',
      'workflow-presets',
      'workflow-model',
      'workflow-drafts',
      'workflow-validation',
      'workflow-execution',
      'approval-rules',
      'approval-rounds',
      'approvals',
      'workflow-fields',
      'workflow-publish',
      'project-templates',
      'field-admin',
      'dictionaries',
      'field-migration',
      'field-values',
      'issue-fields',
    ]),
    'apps/api/src/fields.ts',
    'apps/api/src/workflows.ts',
  ],
  W4: [
    ...domain([
      'jql',
      'search',
      'search-custom',
      'search-history',
      'search-multiple',
      'filters',
      'filter-access',
      'subscriptions',
      'exports',
    ]),
    'apps/api/src/search.ts',
    'apps/worker/src/digests.ts',
  ],
  P2: [
    ...domain([
      'sprint-complete',
      'sprint-conversion',
      'sprint-lock',
      'sprint-members',
      'sprint-read',
      'sprint-write',
    ]),
    'apps/api/src/sprints.ts',
  ],
  P3: domain([
    'plan-access',
    'plan-allocations',
    'plan-apply',
    'plan-capacity',
    'plan-commands',
    'plan-differences',
    'plan-graph',
    'plan-read',
    'plan-recalculate',
    'plan-resources',
    'plan-schedule',
    'plan-snapshots',
    'plan-sources',
    'plans',
  ]),
  S3: domain([
    'asset-access',
    'asset-aql-parser',
    'asset-aql',
    'asset-export',
    'asset-import-match',
    'asset-import-normalize',
    'asset-import-worker',
    'asset-imports',
    'asset-issues',
    'asset-links',
    'asset-loans',
    'asset-read',
    'asset-schema',
    'asset-sources',
    'asset-values',
    'assets',
    'service-brands',
    'service-brand-match',
  ]),
  S2: domain([
    'ops-alerts',
    'ops-change-gate',
    'ops-change-notice',
    'ops-change-policy',
    'ops-change-read',
    'ops-changes',
    'ops-escalations',
    'ops-incident-read',
    'ops-incidents',
    'ops-issues',
    'ops-notice',
    'ops-problems',
    'ops-scheme',
    'ops-services',
    'ops-shifts',
    'ops-sources',
    'ops-timeline',
  ]),
  S1: domain([
    'service-access',
    'service-admin',
    'service-catalog',
    'service-profiles',
    'service-requests',
    'service-replies',
    'service-read',
    'service-share',
    'service-uploads',
    'service-approvals',
    'service-forms',
    'service-notices',
    'service-channels',
    'service-routing',
    'service-knowledge',
    'service-articles',
    'service-reports',
    'sla-calendar',
    'sla-policy',
    'sla-cycles',
    'service-sla',
    'service-queues',
    'service-queue-query',
  ]),
  X3: domain([
    'features',
    'goals',
    'teams',
    'goal-updates',
    'sandbox',
    'sandbox-model',
    'federation',
    'directory-tokens',
    'scim-model',
    'scim-write',
    'scim-read',
  ]),
  // Keep billing independent of the larger assistant module. Passing the
  // review and editor tests alone cannot make the quota check green.
  'X3-quota': domain(['features']),
  'X4-usage': domain(['ai-usage']),
  X4: [
    ...domain([
      'ai-actions',
      'ai-commands',
      'ai-context',
      'ai-facts',
      'ai-format',
      'ai-lifecycle',
      'ai-readonly',
      'ai-review',
      'ai-settings',
      'ai-state',
      'ai-text',
      'ai-usage',
      'ai-worker',
      'ai-write',
      'dialogue-context',
      'dialogue-read',
      'dialogue-state',
      'dialogue-worker',
      'portal-dialogues',
    ]),
    'packages/adapters/src/ai-ollama.ts',
    'packages/adapters/src/ai-runtime.ts',
    'apps/worker/src/ai.ts',
    'apps/api/src/ai-settings.ts',
    'apps/api/src/ai-sessions.ts',
    'apps/api/src/portal-dialogues.ts',
  ],
  P5: [
    ...domain([
      'report-runs',
      'report-series',
      'report-source',
      'report-timelines',
      'report-analysis',
      'report-custom',
      'report-flow',
      'report-forecast',
      'dashboard-read',
      'dashboard-write',
    ]),
    'apps/api/src/dashboards.ts',
    'apps/api/src/reports.ts',
  ],
}
const normalize = (file: string) => relative(process.cwd(), file).split(sep).join('/')
type Counter = { covered: number; total: number }
type FileMeasure = {
  file: string
  lines: Counter
  branches: Counter
  missingLines: number[]
  missingBranches: number[]
}
type TestReport = {
  passed: number
  failed: string[]
  skipped: string[]
  finished: boolean
  files: FileMeasure[]
}
const unique = (values: number[]) =>
  Array.from(new Set(values.filter(Number.isInteger))).sort((a, b) => a - b)

/** Custom Node test reporter: no request bodies, tokens, console streams or database credentials. */
export default async function* reporter(source: AsyncIterable<TestEvent>) {
  const report: TestReport = { passed: 0, failed: [], skipped: [], finished: false, files: [] }
  for await (const event of source) {
    if (event.type === 'test:coverage') {
      report.files = event.data.summary.files.map((file) => ({
        file: normalize(file.path),
        lines: { covered: file.coveredLineCount, total: file.totalLineCount },
        branches: { covered: file.coveredBranchCount, total: file.totalBranchCount },
        missingLines: unique(file.lines.filter((v) => v.count === 0).map((v) => v.line)),
        missingBranches: unique(file.branches.filter((v) => v.count === 0).map((v) => v.line)),
      }))
    }
    if (event.type === 'test:fail') report.failed.push(event.data.name)
    if (event.type === 'test:pass' && event.data.details.type === 'test') {
      if (event.data.skip || event.data.todo) report.skipped.push(event.data.name)
      else report.passed++
    }
    if (event.type === 'test:summary' && !event.data.file) report.finished = event.data.success
  }
  yield JSON.stringify(report) + '\n'
}

async function collect() {
  const args = [
    '--env-file=.env.test',
    '--enable-source-maps',
    '--import',
    'tsx',
    '--experimental-test-coverage',
    ...roots.map((root) => '--test-coverage-include=' + root + '/**/*.ts'),
    '--test-reporter=./scripts/coverage-code.ts',
    '--test',
    '--test-concurrency=1',
    'tests/unit/*.test.ts',
    'tests/contract/*.test.ts',
    'tests/integration/*.test.ts',
  ]
  if (process.allowedNodeEnvironmentFlags.has('--test-coverage-include-all'))
    args.unshift('--test-coverage-include-all')
  const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true })
  const parts: Buffer[] = []
  child.stdout.on('data', (part: Buffer) => parts.push(part))
  const status = await new Promise<number | null>((resolve, reject) => {
    child.once('error', reject)
    child.once('close', resolve)
  })
  let result: TestReport
  try {
    result = JSON.parse(Buffer.concat(parts).toString('utf8')) as TestReport
  } catch {
    throw new Error(
      'Node не вернул завершённый отчёт о покрытии. Проверьте Node 24, .env.test и доступ к PostgreSQL.',
    )
  }
  if (status !== 0) result.finished = false
  return result
}

// Type declarations do not produce executable instructions. Missing runtime files must still fail
// even on early Node 24 releases without --test-coverage-include-all.
async function inventory() {
  const runtime: string[] = []
  const declarations: string[] = []
  for (const root of roots) {
    for (const entry of await readdir(root, { recursive: true })) {
      if (!entry.endsWith('.ts') || entry.endsWith('.d.ts')) continue
      const file = normalize(join(root, entry))
      const code = await readFile(file, 'utf8')
      const emitted = ts
        .transpileModule(code, {
          compilerOptions: {
            module: ts.ModuleKind.ESNext,
            target: ts.ScriptTarget.ES2023,
            removeComments: true,
          },
        })
        .outputText.trim()
      if (!emitted || /^export\s*{\s*};?$/.test(emitted)) declarations.push(file)
      else runtime.push(file)
    }
  }
  return { runtime: runtime.sort(), declarations: declarations.sort() }
}

function sum(files: FileMeasure[], metric: 'lines' | 'branches'): Counter {
  return files.reduce(
    (result, item) => ({
      covered: result.covered + item[metric].covered,
      total: result.total + item[metric].total,
    }),
    { covered: 0, total: 0 },
  )
}

function percent({ covered, total }: Counter) {
  return total ? ((100 * covered) / total).toFixed(2) + '%' : '—'
}

function below({ covered, total }: Counter, minimum: number) {
  return !total || covered * 100 < total * minimum
}

function ranges(lines: number[]) {
  const values: string[] = []
  for (let i = 0; i < lines.length;) {
    const first = lines[i]!
    let last = first
    while (lines[++i] === last + 1) last++
    values.push(first === last ? String(first) : first + '-' + last)
  }
  return values.join(', ')
}

export async function evaluateCodeCoverage(report: TestReport) {
  const { runtime, declarations } = await inventory()
  const measures = new Map(report.files.map((item) => [item.file, item]))
  const issues: string[] = []
  if (!report.finished || !report.passed || report.failed.length)
    issues.push('Прогон тестов завершился с ошибкой.')
  if (report.skipped.length) issues.push('Есть пропущенные сценарии.')
  const files: FileMeasure[] = []
  for (const file of runtime) {
    const item = measures.get(file)
    if (!item) {
      issues.push('Нет данных V8 для ' + file)
      continue
    }
    files.push(item)
    if (below(item.lines, required.lines))
      issues.push(file + ' · строки ' + percent(item.lines) + ' · ' + ranges(item.missingLines))
  }
  const modules = Object.entries(critical).map(([id, names]) => {
    const measured = files.filter((item) => names.includes(item.file))
    const branches = sum(measured, 'branches')
    const lines = sum(measured, 'lines')
    for (const name of names)
      if (!measured.some((item) => item.file === name))
        issues.push(id + ' · обязательный файл не измерен ' + name)
    if (below(branches, required.branches))
      issues.push(id + ' · ветви ' + percent(branches) + ' · требуется ' + required.branches + '%')
    return { id, names, branches, lines }
  })
  return {
    ...report,
    files,
    modules,
    issues,
    required,
    declarations,
    total: { lines: sum(files, 'lines'), branches: sum(files, 'branches') },
    success: !issues.length,
  }
}

async function main() {
  const { values } = parseArgs({ options: { details: { type: 'boolean' } } })
  const result = await evaluateCodeCoverage(await collect())
  const destination = 'coverage/server.json'
  await mkdir('coverage', { recursive: true })
  await writeFile(destination, JSON.stringify(result, null, 2) + '\n', 'utf8')
  console.log(
    'Сервер · ' +
      result.passed +
      ' тестов · ' +
      result.files.length +
      ' файлов · строки ' +
      percent(result.total.lines),
  )
  for (const { id, branches, lines } of result.modules) {
    console.log(
      id +
        ' · ветви ' +
        percent(branches) +
        ' (' +
        branches.covered +
        '/' +
        branches.total +
        ') · строки ' +
        percent(lines),
    )
  }
  for (const row of result.files) {
    if (!values.details) continue
    console.log(
      [
        row.file,
        'строки ' + percent(row.lines),
        'ветви ' + percent(row.branches),
        row.missingBranches.length ? 'непроверенные ветви на строках ' + ranges(row.missingBranches) : '',
      ]
        .filter(Boolean)
        .join(' · '),
    )
  }
  for (const name of result.failed) console.error('Ошибка теста · ' + name)
  for (const name of result.skipped) console.error('Пропущен тест · ' + name)
  for (const issue of result.issues) console.error(issue)
  console.log('Отчёт · ' + destination)
  if (!result.success) process.exitCode = 1
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : 'Не удалось измерить покрытие.')
    process.exitCode = 1
  })
}
