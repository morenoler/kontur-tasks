import { z } from 'zod'
import {
  type Coverage,
  type Entry,
  type Spec,
  linkedTest,
  progress,
  states,
  testIds,
  validateCoverage,
} from './spec-index.js'

type Scope = { through?: string; package?: string }

export function selectEntries(spec: Spec, entries: Entry[], scope: Scope): Entry[] {
  const stage = scope.through
  const pkg = scope.package
  if (stage !== undefined && pkg !== undefined) throw new Error('Выберите один из --through и --package')
  if (stage !== undefined) {
    if (!Object.hasOwn(spec.requirements, stage)) throw new Error(`Неизвестный этап ${stage}`)
    return entries.filter((row) => row.milestone <= stage)
  }
  if (pkg === undefined) return entries
  const selected = new Set<string>()
  const visit = (id: string) => {
    if (selected.has(id)) return
    if (!Object.hasOwn(spec.packages, id)) throw new Error(`Неизвестный пакет ${id}`)
    selected.add(id)
    spec.packages[id]!.needs.forEach(visit)
  }
  visit(pkg)
  return entries.filter((row) => selected.has(row.package))
}

function counts(rows: Entry[]) {
  const total = rows.length
  const passed = rows.filter((entry) => entry.state === 'passed').length
  return { passed, total, percent: total ? Math.round((10000 * passed) / total) / 100 : null }
}

export function summarize(spec: Spec, rows: Entry[]) {
  const available = new Set(rows.map((row) => row.package))
  const pending = new Set(rows.filter((row) => row.state !== 'passed').map((row) => row.package))
  return {
    requirements: counts(rows.filter((row) => row.kind === 'requirement')),
    checks: counts(rows.filter((row) => row.kind === 'check')),
    packages: {
      passed: available.size - pending.size,
      total: available.size,
    },
    states: Object.fromEntries(
      states.map((state) => [state, rows.filter((row) => row.state === state).length]),
    ),
    next: [...pending].filter((pkg) => spec.packages[pkg]!.needs.every((dep) => !pending.has(dep))),
  }
}

const nodeReport = z.object({
  success: z.literal(true),
  finished_at: z.iso.datetime({ offset: true }),
  tests: z.array(linkedTest),
})
const patchSchema = progress.partial().extend({
  ids: z.array(z.string()).min(1),
  report: z.string().min(1).optional(),
  command: z.string().trim().min(1).optional(),
})
const updateSchema = z.array(patchSchema).min(1)

export function applyUpdates(
  spec: Spec,
  input: Coverage,
  edits: unknown,
  readReport: (file: string) => unknown,
): Coverage {
  const patchList = updateSchema.parse(edits)
  const result = structuredClone(input)
  const rows = new Map(result.entries.map((row) => [row.requirement, row]))
  const changed = new Set<string>()
  const reports = new Map<string, z.infer<typeof nodeReport>>()
  for (const { ids, report, command, ...fields } of patchList) {
    if (Boolean(report) !== Boolean(command)) throw new Error('Укажите report и command вместе')
    if (report && (fields.tests || fields.evidence))
      throw new Error('Используйте report либо tests и evidence')
    if (fields.state === 'passed' && !(fields.revision && (report || (fields.tests && fields.evidence)))) {
      throw new Error(`${ids.join(', ')}: нужны ревизия и новый протокол проверок`)
    }
    if (!Object.keys(fields).length && !report) throw new Error('Пустое обновление')
    if (report && !reports.has(report)) {
      const parsed = nodeReport.safeParse(readReport(report))
      if (!parsed.success) throw new Error(`Недействительный или неуспешный протокол ${report}`)
      reports.set(report, parsed.data)
    }
    for (const id of ids) {
      const row = rows.get(id)
      if (!row || changed.has(id)) throw new Error(`Неизвестный или повторный код ${id}`)
      changed.add(id)
      if (row.state === 'passed' && !fields.state) throw new Error(`${id}: укажите состояние после изменения`)
      Object.assign(row, fields)
      if (fields.state === 'passed' && !fields.open_questions) row.open_questions = []
      if (report && command) {
        const run = reports.get(report)!
        row.tests = run.tests.filter((entry) => testIds(entry.name).includes(id))
        if (!row.tests.length) throw new Error(`${id}: нет успешного теста в ${report}`)
        row.evidence = [{ command, exit_code: 0, finished_at: run.finished_at }]
        if (row.kind === 'requirement' && !fields.acceptance) {
          row.acceptance = [
            ...new Set(
              row.tests.flatMap((test) => testIds(test.name)).filter((code) => code.startsWith('AC-')),
            ),
          ]
        }
      }
    }
  }
  return validateCoverage(spec, result)
}
