import { randomUUID } from 'node:crypto'
import { readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { coverageSchema, initialCoverage, loadSpec, validateCoverage, type Coverage } from './spec-index.js'
import { applyUpdates, selectEntries, summarize } from './spec-progress.js'

const manifest = 'docs/coverage.json'
const usage = `pnpm coverage:spec [--json] [режим]
  --init                      Создать реестр только при его отсутствии
  --check                     Проверить целостность всего реестра без приёмки
  --apply файл.json           Применить пакет изменений после проверки
  --summary [область]         Показать прогресс, зависимости и открытые пункты
  --through M1                Приёмка всех этапов до M1 включительно
  --package T00               Приёмка пакета и всех его зависимостей
Без параметров выводится сводка. Инструкция в docs/runbooks/implementation.md.`

function readJson(file: string): unknown {
  return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
}

function save(data: Coverage, create: boolean) {
  const serialized = JSON.stringify(data, null, 2) + '\n'
  if (create) {
    writeFileSync(manifest, serialized, { flag: 'wx' })
    return
  }
  const temp = `${manifest}.${randomUUID()}.tmp`
  writeFileSync(temp, serialized, { flag: 'wx' })
  try {
    renameSync(temp, manifest)
  } catch (error) {
    unlinkSync(temp)
    throw error
  }
}

function main() {
  const { values: flags } = parseArgs({
    options: {
      init: { type: 'boolean' },
      apply: { type: 'string' },
      check: { type: 'boolean' },
      summary: { type: 'boolean' },
      through: { type: 'string' },
      package: { type: 'string' },
      json: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  if (flags.help) {
    console.log(usage)
    return
  }
  const scoped = flags.through !== undefined || flags.package !== undefined
  const actions = [flags.init, flags.apply, flags.check, flags.summary || scoped || undefined]
  if (actions.filter((v) => v !== undefined).length > 1) throw new Error(usage)

  const spec = loadSpec(readFileSync('docs/spec.md', 'utf8'))
  let coverage = flags.init ? initialCoverage(spec) : coverageSchema.parse(readJson(manifest))
  if (flags.apply !== undefined) {
    // Validate links after applying edits, allowing a moved test to be relinked in one operation.
    coverage = applyUpdates(spec, coverage, readJson(flags.apply), readJson)
    save(coverage, false)
  } else {
    coverage = validateCoverage(spec, coverage)
    if (flags.init) save(coverage, true)
  }

  const entries = selectEntries(spec, coverage.entries, flags)
  const stats = summarize(spec, entries)
  const pending = entries.filter((row) => row.state !== 'passed')
  const complete = pending.length === 0
  if (flags.json) {
    console.log(
      JSON.stringify({
        spec_version: spec.spec_version,
        ...stats,
        complete,
        pending: pending.map(({ requirement, package: pkg, state, open_questions }) => ({
          requirement,
          package: pkg,
          state,
          open_questions,
        })),
      }),
    )
  } else {
    const { requirements, checks, packages, next } = stats
    const format = (values: typeof requirements) =>
      `${values.passed}/${values.total} (${values.percent ?? '—'}%)`
    console.log(`ТЗ ${spec.spec_version} · ${entries.length} записей · реестр корректен`)
    console.log(
      `Требования ${format(requirements)} · Приёмки ${format(checks)} · Пакеты ${packages.passed}/${packages.total}`,
    )
    for (const id of next) {
      const plan = spec.packages[id]!
      console.log(
        `Далее ${id} (${plan.stage}) · зависимости ${plan.needs.join(', ') || 'нет'} · разделы ${plan.related_sections.join(', ')}`,
      )
    }
    const show = scoped ? pending : pending.filter((row) => row.state === 'blocked')
    for (const row of show) {
      console.log([row.package, row.requirement, row.state, ...row.open_questions].join(' · '))
    }
    if (scoped && !flags.summary && !complete) {
      console.error(`Приёмка не пройдена. Осталось пунктов — ${pending.length}.`)
    }
  }
  if (scoped && !flags.summary && !complete) process.exitCode = 1
}

try {
  main()
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
}
