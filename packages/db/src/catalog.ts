import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

export type Entry = { name: string; checksum: string }
export type Migration = Entry & { sql: string }

export async function readCatalog(
  root = join(process.cwd(), 'packages/db/migrations'),
): Promise<Migration[]> {
  const files = (await readdir(root)).filter((name) => name.endsWith('.sql')).sort()
  if (!files.length) throw new Error('Empty database migration catalog')
  const seen = new Set<string>()
  return Promise.all(
    files.map(async (name) => {
      const prefix = name.slice(0, 3)
      if (!/^\d{3}_[a-z][a-z0-9_]*\.sql$/.test(name) || seen.has(prefix)) {
        throw new Error('Invalid migration filename or duplicate number: ' + name)
      }
      seen.add(prefix)
      // Keep the same checksum on Windows, Linux and in archives.
      const sql = (await readFile(join(root, name), 'utf8')).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
      if (!sql.trim()) throw new Error('Empty migration: ' + name)
      const checksum = createHash('sha256').update(sql, 'utf8').digest('hex')
      return { name, checksum, sql }
    }),
  )
}

// Never silently reorder, delete or rewrite an applied migration.
export function isPrefix(applied: Entry[], catalog: Entry[]): boolean {
  return applied.every(
    ({ name, checksum }, i) => catalog[i]?.name === name && catalog[i]?.checksum === checksum,
  )
}
