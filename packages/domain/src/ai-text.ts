import { createHash } from 'node:crypto'
import { canonicalJson } from './pagination.js'
import { invalid } from './errors.js'
import type { AiRequest } from '../../contracts/src/ai-model.js'

export const fingerprint = (value: unknown) => createHash('sha256').update(canonicalJson(value)).digest('hex')

// These checks are an additional boundary for pasted text. Credentials from
// integrations, arbitrary custom fields, user records and internal notes are
// never included in the source projection, even if they look harmless.
const secrets = [
  /-----BEGIN [A-Z0-9 ]*(?:PRIVATE KEY|CERTIFICATE)-----/iu,
  /(?:authorization|proxy-authorization|cookie|set-cookie|x-api-key)\s*:/iu,
  /\b(?:bearer|basic)\s+[A-Za-z0-9+/_=.-]{5,}/iu,
  /(?:password|passwd|passphrase|pwd|парол[ьяи]|ключ(?: доступа| API)?|токен|секрет|(?:access|refresh|auth|id)[_-]?token|token|api[_ -]?key|secret(?:[_ -]?key)?|client[_ -]?secret|private[_ -]?key|webhook[_-]?key|session[_-]?(?:key|id))["']?\s*(?:[:=]|[—-]|\s)\s*\S/iu,
  /(?:gh[pousr]_|github_pat_|sk[-_](?:live_|test_)?|xox[bpars]-|AKIA|ASIA|kt_pat_|AIza)[a-z0-9_/-]{10,}/iu,
  /\beyJ[\w-]{6,}\.[\w-]{4,}\.[\w-]{4,}/u,
  /[a-z][\w+.-]{1,20}:\/\/[^\s/@]+:[^\s/@]+@/iu,
  /(?:https?:\/\/|www\.)[^\s?#]+[?#][^\s]+/iu,
  /(?:[0-9a-f]{32,}|[A-Za-z0-9+/_=-]{48,})/iu,
  /[\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u,
]
export function sensitive(text: string) {
  const normalized = text.normalize('NFKC').replace(/[\u200b-\u200f\ufeff]/gu, '')
  const compact = normalized.replace(/\s+/gu, ' ')
  return secrets.some((pattern) => pattern.test(compact)) || /\p{Cc}/u.test(text.replace(/[\n\r\t]/gu, ''))
}
export function checkPrompt(request: AiRequest) {
  if (sensitive(request.instruction)) invalid('instruction', 'SENSITIVE')
  if (request.mode === 'EDITOR' && sensitive(request.fragment)) invalid('fragment', 'SENSITIVE')
}

// Plain text only. Never allow generated mentions to target another user or
// generated links to direct a reader outside a selected source.
export function safeSuggestion(text: string) {
  return (
    !sensitive(text) &&
    !/(?:@|https?:\/\/|www\.|mailto:|javascript:|data:|<\s*\/?[a-z!]|!\[|\]\s*\()/iu.test(text)
  )
}
