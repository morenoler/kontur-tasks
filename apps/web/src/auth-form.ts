import { allowedPassword, failure } from './identity.js'
import type { authText } from './auth-text.js'

export type AuthMode = 'login' | 'recover' | 'reset' | 'join' | 'confirm'
type AuthLabel = keyof typeof authText
export type Credentials = { email: string; password: string; repeat: string; name: string }
export type FieldIssues = Partial<Record<keyof Credentials, AuthLabel>>
export type AuthCommand = { action: string; body: Record<string, string> }

export function validateAuth(mode: AuthMode, fields: Credentials): FieldIssues {
  const issues: FieldIssues = {}
  if (mode === 'login' || mode === 'recover') {
    if (!fields.email.trim()) issues.email = 'missing'
    else if (!/^[^@\s]+@[^@\s]+$/.test(fields.email.trim())) issues.email = 'invalidEmail'
  }
  if (mode === 'join' && !fields.name.trim()) issues.name = 'missing'
  if (mode === 'login' && !fields.password) issues.password = 'missing'
  if (mode === 'reset' || mode === 'join') {
    if (!allowedPassword(fields.password)) issues.password = 'passwordHint'
    if (fields.password !== fields.repeat) issues.repeat = 'passwordMismatch'
  }
  return issues
}

export function authCommand(mode: AuthMode, ticket: string, fields: Credentials): AuthCommand {
  switch (mode) {
    case 'login': return { action: 'login', body: { email: fields.email.trim(), password: fields.password } }
    case 'recover': return { action: 'reset-requests', body: { email: fields.email.trim() } }
    case 'reset': return { action: 'reset', body: { token: ticket, password: fields.password } }
    case 'join': return { action: 'accept-invitation', body: {
      token: ticket, name: fields.name.trim(), password: fields.password,
    } }
    case 'confirm': return { action: 'accept-invitation', body: { token: ticket } }
  }
}

export function authError(raw: unknown, mode: AuthMode): AuthLabel {
  const { status, code, errors } = failure(raw)
  if (code === 'RATE_LIMITED' || status === 429) return 'wait'
  if (status === undefined || status >= 500) return 'offline'
  if (mode === 'login' && (status === 401 || status === 403)) return 'incorrect'
  if (mode === 'confirm' && status === 403) return 'wrongAccount'
  if (mode === 'join' && (status === 409 || code === 'LOGIN_REQUIRED')) return 'existing'
  if (mode !== 'login' && mode !== 'recover' &&
      (status === 404 || status === 410 || /TOKEN|INVITE|INVITATION/.test(code ?? '') ||
       errors?.some((error) => error.field === 'token'))) return 'expired'
  if (errors?.some((error) => error.field === 'password')) return 'passwordHint'
  return 'invalid'
}
