import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { WorkRow, WorkFile } from '../../contracts/src/portfolio-work.js'
import type { Context } from './context.js'
import { invalid, Problem } from './errors.js'
import { issueVisible } from './permissions.js'
import { audit } from './audit.js'
import { emitEvent } from './events.js'

export type WorkOrigin = { source: WorkFile['source']; connection_id: string }
export type WorkBinding = {
  issue_id: string | null
  external_id: string
  native_id: string | null
  team_id: string | null
  revision: string | null
}
export async function workBinding(tx: Tx, ctx: Context, project: string, origin: WorkOrigin, row: WorkRow) {
  // Keys are shared with the original W5 importer. A renamed key still
  // identifies the same Jira issue if its immutable ID was provided.
  const ids = [row.external_id, ...(row.native_id ? [row.native_id] : [])]
  const { rows } =
    await sql<WorkBinding>`select i.id as issue_id,m.external_id,w.native_id,w.team_id,w.version as revision
    from public.import_mappings m left join public.portfolio_work w using(tenant_id,source,connection_id,external_id)
    left join public.issues i on i.tenant_id=m.tenant_id and i.id=m.issue_id
      and i.project_id=${project}::uuid and ${issueVisible(ctx)}
    where m.source=${origin.source} and m.connection_id=${origin.connection_id}::uuid
    and (m.external_id=any(${ids}::text[]) or w.native_id=any(${ids}::text[]))`.execute(tx)
  const binding = rows[0]
  if (rows.some((r) => !r.issue_id)) throw new Problem('NOT_FOUND')
  if (rows.length > 1 || (binding?.native_id && row.native_id && binding.native_id !== row.native_id))
    invalid('external_id', 'MAPPING_CHANGED')
  return binding
}
export async function assignWork(
  tx: Tx,
  ctx: Context,
  origin: WorkOrigin,
  row: WorkRow,
  issue: string,
  team: string,
  prior?: WorkBinding,
) {
  const { source, connection_id } = origin
  const external = prior?.external_id ?? row.external_id
  const native = prior?.native_id ?? row.native_id
  if (!prior) {
    const inserted =
      await sql`insert into public.import_mappings(tenant_id,source,connection_id,external_id,issue_id)
      values(${ctx.tenant_id}::uuid,${source},${connection_id}::uuid,${external},${issue}::uuid)
      on conflict do nothing returning id`.execute(tx)
    if (!inserted.rows.length) invalid('external_id', 'MAPPING_CHANGED')
  }
  if (prior?.team_id === team && prior.native_id === native) return
  const result = await sql<{
    id: string
    version: string
  }>`insert into public.portfolio_work(tenant_id,source,connection_id,external_id,native_id,team_id)
    values(${ctx.tenant_id}::uuid,${source},${connection_id}::uuid,${external},${native},${team}::uuid)
    on conflict(tenant_id,source,connection_id,external_id) do update set
    team_id=excluded.team_id,native_id=excluded.native_id,version=portfolio_work.version+1,updated_at=clock_timestamp()
    returning id,version`.execute(tx)
  const saved = result.rows[0]!
  const action = 'portfolio_work.assigned'
  await audit(tx, ctx, {
    action,
    target_type: 'portfolio_work',
    target_id: saved.id,
    changes: { source, version: Number(saved.version) },
  })
  await emitEvent(tx, {
    tenant_id: ctx.tenant_id,
    actor_id: ctx.user_id,
    aggregate_type: 'portfolio_work',
    aggregate_id: saved.id,
    aggregate_version: saved.version,
    event_type: action,
    correlation_id: ctx.trace_id,
  })
}
