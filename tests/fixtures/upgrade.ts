import { mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readCatalog } from '../../packages/db/src/catalog.js'
import { migrate } from '../../packages/db/src/migrate.js'
import type { temporaryDatabase } from './database.js'

/** Install a real prefix of the catalog, without changing the project's migration directory. */
export async function installThrough(env: Awaited<ReturnType<typeof temporaryDatabase>>, last: string) {
  const all = await readCatalog()
  const end = all.findIndex((m) => m.name === last)
  if (end < 0) throw new Error('Unknown migration ' + last)
  const dir = await mkdtemp(join(tmpdir(), 'kontur-upgrade-'))
  const files: string[] = []
  try {
    for (const m of all.slice(0, end + 1)) {
      const file = join(dir, m.name)
      await writeFile(file, m.sql)
      files.push(file)
    }
    await migrate(env.adminUrl, env.config.DATABASE_URL, dir)
  } finally {
    for (const file of files) await unlink(file)
    await rmdir(dir)
  }
}
