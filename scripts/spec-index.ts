import { readFileSync, realpathSync, statSync } from 'node:fs'
import { declaredTests } from './spec-tests.js'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { z } from 'zod'

const word = z.string().trim().min(1)
const list = z.array(word)
const packageSchema = z.strictObject({
  stage: word,
  needs: list,
  requirements: list,
  checks: list,
  related_sections: list,
})
const indexSchema = z.strictObject({
  spec_version: word,
  requirements: z.record(z.string(), list),
  checks: z.record(z.string(), list),
  packages: z.record(z.string(), packageSchema),
})
export type Spec = z.infer<typeof indexSchema>
export const states = ['todo', 'in_progress', 'review', 'passed', 'blocked'] as const
export const linkedTest = z.strictObject({ file: word, name: word })
export const evidence = z.strictObject({
  command: word,
  exit_code: z.number().int(),
  finished_at: z.iso.datetime({ offset: true }),
  note: word.optional(),
})
export const progress = z.strictObject({
  state: z.enum(states),
  acceptance: list,
  tests: z.array(linkedTest),
  implementation_files: list,
  revision: z
    .string()
    .regex(/^[0-9a-f]{7,64}$/i)
    .nullable(),
  evidence: z.array(evidence),
  open_questions: list,
})
const entrySchema = progress.extend({
  requirement: word,
  kind: z.enum(['requirement', 'check']),
  milestone: word,
  package: word,
})
export const coverageSchema = z.strictObject({
  spec_version: word,
  entries: z.array(entrySchema),
})
export type Entry = z.infer<typeof entrySchema>
export type Coverage = z.infer<typeof coverageSchema>

function invariant(ok: unknown, detail: string): asserts ok {
  if (!ok) throw new Error(detail)
}

/** Index R2 is accepted only when the rendered requirements and the dependency graph agree. */
export function loadSpec(source: string): Spec {
  const block = source.split(/^## R2\..*$/m)[1]?.match(/^~~~json\r?\n([\s\S]*?)^~~~\s*$/m)
  invariant(block?.[1], 'docs/spec.md: не найден блок JSON в R2')
  const spec = indexSchema.parse(JSON.parse(block[1]))
  const ids = new Map<string, string>()
  const rows = [
    ...source.matchAll(/^(?:- )?\*\*((?:AC-)?[ABWPSXQ]\d+-\d{2})\*\* \[(M\d)\]/gm),
    ...source.matchAll(/^\| (AC-Q2-\d{2}) · (M\d) \|/gm),
  ]
  for (const [, id, stage] of rows) {
    invariant(id && stage && !ids.has(id), `ТЗ: повторный код ${id}`)
    ids.set(id, stage)
  }
  const indexed = new Set<string>()
  for (const kind of ['requirements', 'checks'] as const) {
    for (const [milestone, codes] of Object.entries(spec[kind])) {
      invariant(/^M\d$/.test(milestone), `Неизвестный этап ${milestone}`)
      for (const code of codes) {
        invariant(!indexed.has(code), `R2: повторный код ${code}`)
        invariant(
          ids.get(code) === milestone && code.startsWith('AC-') === (kind === 'checks'),
          `R2: неверный этап или тип ${code}`,
        )
        indexed.add(code)
      }
    }
  }
  for (const id of ids.keys()) invariant(indexed.has(id), `R2: пропущен ${id}`)

  const assigned = new Set<string>()
  const table = new Map<string, { stage: string; needs: string[] }>()
  for (const [, id, stage, deps] of source.matchAll(/^\| (T\d{2}) \| (M\d) \| ([^|]+) \|/gm)) {
    invariant(id && stage && deps && !table.has(id), `Q3: повтор пакета ${id}`)
    table.set(id, { stage, needs: deps.match(/T\d{2}/g) ?? [] })
  }
  for (const [pkg, plan] of Object.entries(spec.packages)) {
    const row = table.get(pkg)
    invariant(
      row && row.stage === plan.stage && row.needs.join() === plan.needs.join(),
      `R2: граф пакета ${pkg} расходится с Q3`,
    )
    for (const dep of plan.needs) {
      // Packages are numbered in topological order, starting at T00.
      const parent = spec.packages[dep]
      invariant(parent && dep < pkg && parent.stage <= plan.stage, `${pkg}: неверная зависимость ${dep}`)
    }
    for (const kind of ['requirements', 'checks'] as const) {
      for (const id of plan[kind]) {
        invariant(
          spec[kind][plan.stage]?.includes(id) && !assigned.has(id),
          `${pkg}: некорректное назначение ${id}`,
        )
        assigned.add(id)
      }
    }
  }
  for (const pkg of table.keys()) invariant(Object.hasOwn(spec.packages, pkg), `R2: пропущен пакет ${pkg}`)
  for (const id of ids.keys()) invariant(assigned.has(id), `R2: код ${id} без пакета`)
  return spec
}

export function initialCoverage(spec: Spec): Coverage {
  const entries: Entry[] = []
  for (const [pkg, plan] of Object.entries(spec.packages)) {
    for (const id of [...plan.requirements, ...plan.checks]) {
      entries.push({
        requirement: id,
        kind: id.startsWith('AC-') ? 'check' : 'requirement',
        milestone: plan.stage,
        package: pkg,
        state: 'todo',
        acceptance: [],
        tests: [],
        implementation_files: [],
        revision: null,
        evidence: [],
        open_questions: [],
      })
    }
  }
  return { spec_version: spec.spec_version, entries }
}

export function testIds(name: string): string[] {
  return [...new Set(name.match(/(?<![A-Za-z0-9_-])(?:AC-)?[ABWPSXQ]\d+-\d{2}(?![A-Za-z0-9_-])/g) ?? [])]
}

function assertFile(root: string, file: string) {
  const parts = file.split('/')
  invariant(
    !file.includes('\\') &&
      !file.includes(':') &&
      !isAbsolute(file) &&
      !parts.some(
        (part) =>
          ['', '.', '..', '.local', '.git', 'node_modules', 'dist'].includes(part) ||
          (part !== '.env.example' && /^\.env(?:\.|$)/.test(part)),
      ),
    `Недопустимый путь ${file}`,
  )
  const absolute = realpathSync(resolve(root, file))
  const local = relative(root, absolute)
  invariant(
    !isAbsolute(local) && !local.startsWith('..' + sep) && statSync(absolute).isFile(),
    `Файл недоступен в проекте: ${file}`,
  )
}

export function validateCoverage(spec: Spec, input: unknown, cwd = process.cwd()): Coverage {
  const coverage = coverageSchema.parse(input)
  const expected = new Map(initialCoverage(spec).entries.map((row) => [row.requirement, row]))
  invariant(coverage.spec_version === spec.spec_version, 'Версия ТЗ расходится с docs/coverage.json')
  invariant(coverage.entries.length === expected.size, `Ожидается ${expected.size} записей покрытия`)
  const seen = new Set<string>()
  const root = realpathSync(cwd)
  const files = new Set<string>()
  for (const item of coverage.entries) {
    const id = item.requirement
    const base = expected.get(id)
    invariant(
      !seen.has(id) &&
        base?.package === item.package &&
        base.kind === item.kind &&
        base.milestone === item.milestone,
      `${id}: код, тип, пакет или этап расходятся с R2`,
    )
    seen.add(id)
    for (const ref of item.acceptance) {
      invariant(
        base.kind === 'requirement' && expected.get(ref)?.kind === 'check',
        `${id}: несуществующий сценарий ${ref}`,
      )
    }
    if (item.state === 'blocked')
      invariant(item.open_questions.length >= 2, `${id}: для blocked укажите причину и следующее действие`)
    if (item.state === 'passed') {
      invariant(
        item.tests.length &&
          item.implementation_files.length &&
          item.revision &&
          item.evidence.length &&
          item.evidence.every((e) => e.exit_code === 0) &&
          !item.open_questions.length,
        `${id}: для passed нужны тест, файлы, ревизия, успешный протокол и отсутствие блокеров`,
      )
    }
    for (const test of item.tests) {
      const codes = testIds(test.name)
      invariant(
        /^tests\/.+\.(?:test|spec)\.[cm]?[jt]sx?$/.test(test.file) && codes.includes(id),
        `${id}: нет кода в имени теста или неверный путь ${test.file}`,
      )
      for (const code of codes) invariant(expected.has(code), `${id}: неизвестный код теста ${code}`)
      files.add(test.file)
    }
    for (const file of item.implementation_files) files.add(file)
  }
  for (const file of files) assertFile(root, file)
  const declared = new Map<string, Set<string>>()
  for (const item of coverage.entries) {
    for (const { file, name } of item.tests) {
      if (!declared.has(file))
        declared.set(file, declaredTests(file, readFileSync(resolve(root, file), 'utf8')))
      invariant(
        declared.get(file)!.has(name),
        item.requirement + ' · не найдено объявление теста в ' + file + ' · ' + name,
      )
    }
  }
  return coverage
}
