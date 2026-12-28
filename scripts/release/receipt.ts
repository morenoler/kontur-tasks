import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { readCatalog } from '../../packages/db/src/catalog.js'
import { collectPackaged, engines } from './journeys.js'
import { checkReports, releaseTarget } from './manifest.js'
import { report, verifiedDelivery } from './report.js'

export function receipt(
  original: ReturnType<typeof checkReports>,
  smoke: unknown,
  profiles: unknown[],
  summary: unknown,
) {
  const { build, smoke: producer } = original
  const { smoke: receiver } = checkReports(build.revision, build.images, producer.migrations, build, smoke)
  const journeys = collectPackaged(profiles, releaseTarget(build))
  const packaged = Date.parse(producer.finished_at)
  if (
    Date.parse(receiver.started_at) < packaged ||
    journeys.runs.some((run) => Date.parse(run.started_at) < packaged)
  )
    throw new Error('Нужны результаты повторной проверки после исходной сборки.')
  if (!isDeepStrictEqual(journeys, summary))
    throw new Error('Сводка Q2 отличается от протоколов браузеров. Повторите report:journeys --delivery.')
  return { producer, receiver, journeys }
}

export type Receipt = ReturnType<typeof receipt>

export async function readReceipt(revision: string) {
  if (!/^[0-9a-f]{40}$/.test(revision)) throw new Error('Укажите полный идентификатор ревизии.')
  const original = await verifiedDelivery(revision, 'before-load', await readCatalog())
  const dir = join('reports', 'delivery', revision)
  const load = (name: string) => report(join(dir, 'journeys', name + '.json'), 512 * 1024)
  const result = receipt(
    original,
    await report(join(dir, 'smoke.json')),
    await Promise.all(engines.map(load)),
    await load('summary'),
  )
  return { data: original.evidence, result, dir }
}
