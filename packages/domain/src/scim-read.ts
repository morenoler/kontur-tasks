import { sql } from 'kysely'
import type {} from '../../db/src/federation-schema.js'
import type { Tx } from '../../db/src/index.js'
import {
  uri,
  type DirectoryKind,
  type ScimQuery,
  type ScimUser,
  type ScimGroup,
} from '../../contracts/src/scim.js'
import { filterBy } from './scim-model.js'
import { Problem } from './errors.js'

type RecordRow = {
  id: string
  external_id: string | null
  name: string
  stamp: string
  created_at: Date
  last_modified: Date
  local_id: string
}
type Person = RecordRow & { email: string; active: boolean }
type Team = RecordRow & { members: string[] }
function core(row: RecordRow, resourceType: 'User' | 'Group', base: string) {
  return {
    id: row.id,
    ...(row.external_id === null ? {} : { externalId: row.external_id }),
    displayName: row.name,
    meta: {
      resourceType,
      created: row.created_at.toISOString(),
      lastModified: row.last_modified.toISOString(),
      version: 'W/"' + row.stamp + '"',
      location: base + '/' + resourceType + 's/' + row.id,
    },
  }
}
function user(row: Person, base: string): ScimUser {
  return {
    ...core(row, 'User', base),
    schemas: [uri.user],
    userName: row.email,
    active: row.active,
    name: { formatted: row.name },
    emails: [{ value: row.email, type: 'work', primary: true }],
  }
}
function group(row: Team, base: string): ScimGroup {
  return {
    ...core(row, 'Group', base),
    schemas: [uri.group],
    members: row.members.map((value) => ({ value })),
  }
}

function people(tx: Tx) {
  return tx
    .selectFrom('scim_users as d')
    .innerJoin('users as u', 'u.id', 'd.user_id')
    .innerJoin('memberships as m', (j) =>
      j.onRef('m.tenant_id', '=', 'd.tenant_id').onRef('m.user_id', '=', 'd.user_id'),
    )
    .where('d.deleted_at', 'is', null)
    .whereRef('u.directory_owner', '=', 'd.tenant_id')
    .select([
      'd.id',
      'd.external_id',
      'd.created_at',
      'd.user_id as local_id',
      'u.name',
      'u.email',
      sql<boolean>`u.state='ACTIVE' and m.state='ACTIVE'`.as('active'),
      sql<string>`concat_ws('.',d.version,u.version,m.version)`.as('stamp'),
      sql<Date>`greatest(d.updated_at,u.updated_at,m.updated_at)`.as('last_modified'),
    ])
}
function teams(tx: Tx) {
  return tx
    .selectFrom('scim_groups as d')
    .innerJoin('groups as g', 'g.id', 'd.group_id')
    .where('d.deleted_at', 'is', null)
    .where('g.active', '=', true)
    .select([
      'd.id',
      'd.external_id',
      'd.created_at',
      'd.group_id as local_id',
      'g.name',
      sql<string>`concat_ws('.',d.version,g.version)`.as('stamp'),
      sql<Date>`greatest(d.updated_at,g.updated_at)`.as('last_modified'),
      sql<string[]>`array(select s.id from public.group_members m join public.scim_users s on
      s.tenant_id=m.tenant_id and s.user_id=m.user_id and s.deleted_at is null
      where m.tenant_id=d.tenant_id and m.group_id=g.id order by s.id)`.as('members'),
    ])
}
export async function personById(tx: Tx, id: string, base: string) {
  const row = await people(tx).where('d.id', '=', id).executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  return { data: user(row, base), localId: row.local_id }
}
export async function groupById(tx: Tx, id: string, base: string) {
  const row = await teams(tx).where('d.id', '=', id).executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  return { data: group(row, base), localId: row.local_id }
}

function condition(kind: DirectoryKind, filter?: string) {
  const f = filterBy(kind, filter)
  if (!f) return sql<boolean>`true`
  switch (f.key) {
    case 'id':
      return sql<boolean>`d.id::text=${f.value.toLowerCase()}`
    case 'externalid':
      return sql<boolean>`d.external_id=${f.value}`
    case 'username':
      return sql<boolean>`u.email=${f.value.toLowerCase()}`
    case 'active':
      return sql<boolean>`(u.state='ACTIVE' and m.state='ACTIVE')=${f.value}`
    case 'displayname': {
      const name = kind === 'users' ? sql.ref('u.name') : sql.ref('g.name')
      return sql<boolean>`lower(${name} collate pg_catalog."pg_c_utf8")=${f.value.toLowerCase()}`
    }
  }
}
export async function listDirectory(tx: Tx, kind: DirectoryKind, base: string, query: ScimQuery) {
  const where = condition(kind, query.filter)
  const count = Math.min(query.count ?? 100, 100)
  const startIndex = Math.max(query.startIndex ?? 1, 1)
  const offset = startIndex - 1
  const results = (total: unknown, Resources: unknown[]) => ({
    schemas: [uri.list],
    totalResults: Number(total),
    startIndex,
    itemsPerPage: Resources.length,
    Resources,
  })
  if (kind === 'users') {
    const source = people(tx).where(where)
    const total = await source.clearSelect().select(tx.fn.countAll().as('total')).executeTakeFirstOrThrow()
    const items = await source.orderBy('d.id').limit(count).offset(offset).execute()
    return results(
      total.total,
      items.map((r) => user(r, base)),
    )
  }
  const source = teams(tx).where(where)
  const total = await source.clearSelect().select(tx.fn.countAll().as('total')).executeTakeFirstOrThrow()
  const items = await source.orderBy('d.id').limit(count).offset(offset).execute()
  return results(
    total.total,
    items.map((r) => group(r, base)),
  )
}
