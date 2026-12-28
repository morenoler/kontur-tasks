import { Problem } from '../../../packages/domain/src/errors.js'

export function safeError(raw: unknown) {
  if (raw instanceof Problem) return raw
  const e = raw as { code?: string; statusCode?: number; message?: string }
  const code = e?.code ?? ''
  if (code === 'KQ001') return new Problem('QUOTA_EXCEEDED')
  if (code === 'KQ002') return new Problem('KEY_REUSED')
  if (code === 'KQ003') return new Problem('CONFLICT')
  if (code === '23505') return new Problem('CONFLICT')
  if (code === '23503' || code === '23502' || code === '22P02' || code === '22003' || code === '22007')
    return new Problem('VALIDATION_ERROR')
  if (code === '23514')
    return new Problem(e.message?.toLowerCase().includes('owner') ? 'LAST_OWNER' : 'VALIDATION_ERROR')
  if (code === '40001' || code === '40P01') return new Problem('CONFLICT')
  if (code === '55P03') return new Problem('IN_PROGRESS', undefined, 1)
  if (
    /^(08|57P0|EHOSTUNREACH|ENETUNREACH|ECONN|ETIMEDOUT|ENOTFOUND|EPIPE|EAI_AGAIN|53300)/.test(code) ||
    /connection (?:terminated|ended|timeout)|timeout exceeded when trying to connect/i.test(e?.message ?? '')
  )
    return new Problem('DEPENDENCY_UNAVAILABLE', undefined, 3)
  if (e?.statusCode === 413) return new Problem('PAYLOAD_TOO_LARGE')
  if (e?.statusCode && e.statusCode >= 400 && e.statusCode < 500) return new Problem('BAD_REQUEST')
  return new Problem('INTERNAL_ERROR')
}
