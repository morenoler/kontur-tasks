import { rm } from 'node:fs/promises'
import { join } from 'node:path'

// A retry invalidates the combined page even if the check is interrupted.
// Never remove the producer's delivery/report.html or a partial story result.
export async function invalidateReceipt(revision: string) {
  if (!/^[0-9a-f]{40}$/.test(revision)) throw new Error('Expected a full commit ID.')
  await rm(join('reports', 'delivery', revision, 'acceptance.html'), { force: true })
}
