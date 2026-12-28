import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { JournalError, journalDirectory, readJournal } from './journal.js'
import { availabilitySummary, calendarMonth, MonthError } from './month.js'
import { availabilityPage } from './view.js'

try {
  const options = parseArgs({ options: { month: { type: 'string' }, zone: { type: 'string' } } })
  const period = calendarMonth(options.values.month ?? '', options.values.zone)
  const out = join('reports', 'availability', period.month, period.zone.replaceAll('/', '-'))
  const summary = join(out, 'summary.json')
  const report = join(out, 'report.html')
  await mkdir(out, { recursive: true, mode: 0o700 })
  await Promise.all([rm(summary, { force: true }), rm(report, { force: true })])
  const journal = await readJournal(journalDirectory(), period.start, period.stop)
  const result = availabilitySummary(period, journal)
  const html = availabilityPage(result)
  await writeFile(summary, JSON.stringify(result, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  await writeFile(report, html, { flag: 'wx', mode: 0o600 })
  console.log(
    JSON.stringify({
      status: result.status,
      target_met: result.target_met,
      minutes: result.minutes,
      logout_failures: result.logout_failures,
      summary,
      report,
    }),
  )
} catch (error) {
  console.error(
    error instanceof JournalError || error instanceof MonthError
      ? error.message
      : 'Не удалось собрать отчёт. Проверьте журнал, права доступа и параметры --month ГГГГ-ММ и --zone UTC.',
  )
  process.exitCode = 1
}
