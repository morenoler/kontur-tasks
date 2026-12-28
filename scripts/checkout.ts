import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'

export type Checkout = { revision: string | null; dirty: boolean | null }

export function checkoutFacts(cwd = process.cwd()): Checkout {
  const unknown = { revision: null, dirty: null }
  // An extracted source archive can be inside another repository.
  // Never attribute its results to the parent working tree.
  if (!existsSync(cwd + '/.git')) return unknown
  const git = (...args: string[]) =>
    execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    }).trim()
  try {
    const revision = git('rev-parse', '--verify', 'HEAD^{commit}')
    if (!/^[0-9a-f]{40}$/.test(revision)) return unknown
    return { revision, dirty: !!git('status', '--porcelain', '--untracked-files=normal') }
  } catch {
    return unknown
  }
}

export function finishedCheckout(started: Checkout, finished = checkoutFacts()): Checkout {
  if (started.revision !== finished.revision) return { revision: null, dirty: true }
  if (started.dirty === true || finished.dirty === true) return { revision: started.revision, dirty: true }
  return {
    revision: started.revision,
    dirty: started.dirty === false && finished.dirty === false ? false : null,
  }
}
