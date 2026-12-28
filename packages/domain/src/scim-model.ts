import { z } from 'zod'
import type { DirectoryKind, ScimGroup, ScimUser, ScimPatch } from '../../contracts/src/scim.js'
import { Problem } from './errors.js'

export class ScimProblem extends Problem {
  constructor(
    readonly scimType:
      'invalidFilter' | 'invalidValue' | 'invalidPath' | 'mutability' | 'noTarget' | 'tooMany',
  ) {
    super('BAD_REQUEST')
  }
}
export function readScim<T>(schema: z.ZodType<T>, raw: unknown): T {
  const parsed = schema.safeParse(raw)
  if (!parsed.success) throw new ScimProblem('invalidValue')
  return parsed.data
}
export function filterBy(kind: DirectoryKind, filter?: string) {
  if (filter === undefined) return
  const match =
    /^\s*(id|externalId|userName|displayName|active)\s+eq\s+("(?:[^"\\]|\\.)*"|true|false)\s*$/i.exec(filter)
  if (!match) throw new ScimProblem('invalidFilter')
  const key = match[1]!.toLowerCase()
  if (kind === 'groups' && (key === 'active' || key === 'username')) throw new ScimProblem('invalidFilter')
  let value: unknown
  try {
    value = JSON.parse(match[2]!)
  } catch {
    throw new ScimProblem('invalidFilter')
  }
  if (key === 'active' && typeof value === 'boolean') return { key: 'active' as const, value }
  if (typeof value !== 'string' || key === 'active' || value.includes('\u0000'))
    throw new ScimProblem('invalidFilter')
  return { key: key as 'id' | 'externalid' | 'username' | 'displayname', value }
}
export function checkStamp(current: string, supplied: string | undefined) {
  if (supplied !== undefined && supplied !== '*' && supplied !== current) throw new Problem('STALE_VERSION')
}
const record = z.record(z.string(), z.unknown())
function edits(update: ScimPatch) {
  return update.Operations.flatMap(({ op, path, value }) => {
    const action = op.toLowerCase()
    if (action !== 'remove' && value === undefined) throw new ScimProblem('invalidValue')
    if (path !== undefined) return [{ action, path, value }]
    if (action === 'remove') throw new ScimProblem('invalidPath')
    const entries = Object.entries(readScim(record, value))
    if (!entries.length) throw new ScimProblem('invalidValue')
    return entries.map(([path, value]) => ({ action, path, value }))
  })
}
export function patchPerson(row: ScimUser, input: ScimPatch) {
  const result: Record<string, unknown> = {
    userName: row.userName,
    active: row.active,
    displayName: row.displayName,
    externalId: row.externalId,
  }
  const names: Record<string, string> = {
    username: 'userName',
    displayname: 'displayName',
    'name.formatted': 'displayName',
    externalid: 'externalId',
    active: 'active',
  }
  for (const { path, action, value } of edits(input)) {
    const key = path.toLowerCase()
    if (key === 'name') {
      const name = readScim(
        z.object({
          formatted: z.string().optional(),
          givenName: z.string().optional(),
          familyName: z.string().optional(),
        }),
        value,
      )
      result.displayName = name.formatted ?? [name.givenName, name.familyName].filter(Boolean).join(' ')
      continue
    }
    if (key === 'emails' || /^emails\[type\s+eq\s+"work"\]\.value$/i.test(key)) {
      result.emails = key === 'emails' ? value : [{ value, primary: true }]
      continue
    }
    if (!Object.hasOwn(names, key)) throw new ScimProblem('invalidPath')
    const field = names[key]!
    if (action === 'remove') {
      if (field !== 'externalId') throw new ScimProblem('mutability')
      delete result[field]
    } else result[field] = value
  }
  return result
}
export function patchGroup(
  row: ScimGroup,
  input: ScimPatch,
): Record<string, unknown> & { members: { value: string }[] } {
  const members = new Set(row.members.map((m) => m.value))
  const result: Record<string, unknown> = { displayName: row.displayName, externalId: row.externalId }
  for (const { path, action, value } of edits(input)) {
    const key = path.toLowerCase()
    if (key === 'externalid' || key === 'displayname') {
      if (action === 'remove') {
        if (key !== 'externalid') throw new ScimProblem('mutability')
        delete result.externalId
      } else result[key === 'externalid' ? 'externalId' : 'displayName'] = value
      continue
    }
    const one = /^members\s*\[\s*value\s+eq\s+"([a-f0-9-]{36})"\s*\]$/i.exec(key)
    if (one && action === 'remove') {
      if (!members.delete(readScim(z.uuid(), one[1]))) throw new ScimProblem('noTarget')
      continue
    }
    if (key !== 'members') throw new ScimProblem('invalidPath')
    if (action === 'remove' && value === undefined) {
      members.clear()
      continue
    }
    const affected = readScim(z.array(z.object({ value: z.uuid() })).max(2000), value)
    if (action === 'replace') members.clear()
    for (const item of affected) {
      if (action === 'remove') {
        if (!members.delete(item.value)) throw new ScimProblem('noTarget')
      } else members.add(item.value)
    }
    if (members.size > 2000) throw new ScimProblem('tooMany')
  }
  return { ...result, members: [...members].map((value) => ({ value })) }
}
