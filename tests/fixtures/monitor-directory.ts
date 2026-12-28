import type { TestContext } from 'node:test'
import { mkdtemp, readdir, rmdir, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

export async function temporaryMonitor(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'kontur-monitor-'))
  t.after(async () => {
    for (const file of await readdir(dir)) await unlink(join(dir, file))
    await rmdir(dir)
  })
  return dir
}
