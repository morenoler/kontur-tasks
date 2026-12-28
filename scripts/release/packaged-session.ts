import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { isDeepStrictEqual } from 'node:util'
import { treeChecksum } from '../web-build.js'
import { runBrowser, CheckError } from '../playwright-run.js'
import type { Run } from '../journeys.js'
import { browserEdge } from './browser-edge.js'
import { withStack, type Compose } from './compose.js'
import { inspectRelease } from './images.js'

type Images = ReturnType<typeof inspectRelease>

function currentImages(compose: Compose, expected: Images) {
  const ids = ['api', 'worker', 'edge'].map((role) => compose(['ps', '--quiet', role]).trim())
  if (ids.some((id) => !/^[0-9a-f]{64}$/.test(id)))
    throw new CheckError('Не найдены процессы проверяемой поставки.')
  const running = execFileSync(
    'docker',
    ['inspect', '--type', 'container', '--format', '{{.Image}}', ...ids],
    { encoding: 'utf8', windowsHide: true },
  )
    .trim()
    .split(/\r?\n/)
  // The TLS edge and the two short-lived setup commands use the tools image.
  if (
    !isDeepStrictEqual(
      running,
      expected.map((image) => image.id),
    )
  )
    throw new CheckError('Сменились образы контейнеров.')
  return ids[0]!
}

async function clientHash(id: string) {
  const dir = await mkdtemp(join(tmpdir(), 'kontur-web-'))
  try {
    execFileSync('docker', ['cp', id + ':/app/dist/web/.', dir], { windowsHide: true, stdio: 'pipe' })
    return treeChecksum(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

export async function packagedSession(revision: string, images: Images, item: Run, browser: string) {
  if (!item.story || item.grep) throw new CheckError('Для образов доступны только истории Q2.')
  const edge = await browserEdge()
  const password = randomBytes(32).toString('hex')
  const fixture = {
    origin: edge.origin,
    password,
    shop: !!item.viewport,
    service: item.milestone === 'M5' || item.milestone === 'M6',
  }
  try {
    return await withStack(
      revision,
      async (compose, certificate) => {
        const start = ['up', '--detach', '--wait', '--wait-timeout', '90']
        console.log('Подготовка одноразовой базы и сервисов Q2.')
        compose([...start, 'db', 'objects', 'edge', 'peers'])
        compose(['run', '--rm', '-T', 'migrate'])
        compose(['run', '--rm', '-T', 'tools'])
        const seed = compose(['run', '--rm', '-T', 'seed'])
        if (!seed.includes('Journey fixture ready.'))
          throw new CheckError('Не удалось подготовить начальные данные.')
        compose([...start, 'api', 'worker'])
        const api = currentImages(compose, images)
        const web_sha256 = await clientHash(api)
        await edge.connect(compose, certificate)
        const tests = await runBrowser(
          item,
          { KONTUR_E2E_ORIGIN: edge.origin, KONTUR_E2E_PASSWORD: password },
          browser,
          true,
        )
        if (api !== currentImages(compose, images))
          throw new CheckError('В ходе проверки заменён контейнер API.')
        return { web_sha256, tests }
      },
      fixture,
    )
  } finally {
    await edge.close()
  }
}
