import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const stamp = 'dist/web-build.json'
const sources = [
  'apps/web/index.html',
  'apps/web/vite.config.ts',
  'apps/web/public',
  'apps/web/src',
  'packages/contracts/src',
  'tsconfig.json',
  'tsconfig.web.json',
  'pnpm-lock.yaml',
  'package.json',
]

export function treeChecksum(root: string, paths = ['.']) {
  const hash = createHash('sha256')
  function visit(name: string) {
    const file = resolve(root, name)
    const stat = lstatSync(file)
    if (stat.isDirectory()) {
      for (const nested of readdirSync(file).sort()) visit(name + '/' + nested)
    } else if (stat.isFile()) {
      const digest = createHash('sha256').update(readFileSync(file)).digest('hex')
      hash.update(JSON.stringify([name, digest]) + '\n')
    } else throw new Error('Unexpected file type in the web build.')
  }
  for (const name of paths.toSorted()) visit(name)
  return hash.digest('hex')
}

export function webBuild(site: string) {
  return { inputs: treeChecksum('.', sources), web_sha256: treeChecksum(site) }
}

export function checkWebBuild(actual: ReturnType<typeof webBuild>, saved: unknown) {
  if (
    !saved ||
    typeof saved !== 'object' ||
    !('inputs' in saved) ||
    !('web_sha256' in saved) ||
    saved.inputs !== actual.inputs ||
    saved.web_sha256 !== actual.web_sha256
  )
    throw new Error('Web client inputs or output changed since the last build.')
}

export function recordedBuild() {
  return JSON.parse(readFileSync(stamp, 'utf8')) as unknown
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  writeFileSync(stamp, JSON.stringify(webBuild('dist/web')) + '\n')
}
