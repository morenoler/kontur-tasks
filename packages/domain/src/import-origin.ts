import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { SourceKind } from '../../contracts/src/source-import.js'
import type { WorkFile } from '../../contracts/src/portfolio-work.js'
import type { Context } from './context.js'

// Both W5 and portfolio uploads use the same external key space.
export async function importOrigin(
  tx: Tx,
  ctx: Context,
  project: string,
  source: SourceKind | WorkFile['source'],
  name: string,
) {
  await sql`insert into public.import_origins (tenant_id,project_id,source,name)
    values(${ctx.tenant_id}::uuid,${project}::uuid,${source},${name}) on conflict do nothing`.execute(tx)
  const result = await sql<{ id: string }>`select id from public.import_origins
    where project_id=${project}::uuid and source=${source} and name=${name}`.execute(tx)
  return result.rows[0]!.id
}
