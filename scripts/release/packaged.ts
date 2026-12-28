import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { readCatalog } from '../../packages/db/src/catalog.js'
import { checkObservations, storyRuns, type Story, type Observation } from '../journeys.js'
import { CheckError } from '../playwright-run.js'
import { inspectRelease } from './images.js'
import { verifiedDelivery } from './report.js'
import { packagedSession } from './packaged-session.js'

export async function deliveryIdentity(
  revision: string,
  installed: ReturnType<typeof inspectRelease> | 'before-load',
) {
  const { build } = await verifiedDelivery(revision, installed, await readCatalog())
  return {
    revision,
    archive_sha256: build.archive.sha256,
    platform: build.images[0]!.platform,
    images: { api: build.images[0]!.id, worker: build.images[1]!.id, tools: build.images[2]!.id },
    services: ['postgresql', 'rustfs'],
    test_peers: ['smtp', 'clamd', 'ollama'],
  }
}

export async function runPackaged(revision: string, browser: string, ids: Story[], suffix: string) {
  const dir = join('reports', 'delivery', revision, 'journeys')
  const file = join(dir, browser + suffix + '.json')
  await mkdir(dir, { recursive: true })
  const started_at = new Date().toISOString()
  const start = { started_at, browser, ids }
  await writeFile(file, JSON.stringify({ success: false, revision, ...start }) + '\n')
  if (!suffix) await writeFile(join(dir, 'summary.json'), JSON.stringify({ success: false }) + '\n')
  console.log('Сверка поставки с установленными образами.')
  const images = inspectRelease(revision)
  const delivery = await deliveryIdentity(revision, images)
  const observations: Observation[] = []
  let web_sha256: string | undefined
  for (const item of storyRuns(ids)) {
    console.log(item.story, item.viewport ?? 'desktop + mobile')
    const result = await packagedSession(revision, images, item, browser)
    if (web_sha256 && web_sha256 !== result.web_sha256)
      throw new CheckError('В ходе проверки изменился веб-клиент.')
    web_sha256 = result.web_sha256
    observations.push(...result.tests)
  }
  const tests = checkObservations(ids, observations)
  if (!web_sha256 || !isDeepStrictEqual(delivery, await deliveryIdentity(revision, inspectRelease(revision))))
    throw new CheckError('В ходе проверки изменился комплект.')
  await writeFile(
    file,
    JSON.stringify(
      { ...start, success: true, delivery, web_sha256, tests, finished_at: new Date().toISOString() },
      null,
      2,
    ) + '\n',
  )
  console.log(file)
}
