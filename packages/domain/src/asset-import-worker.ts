import type { Tx } from '../../db/src/index.js'
import type { Plan, BatchRow } from '../../db/src/batch-schema.js'
import type { AssetInput, AssetPatch } from '../../contracts/src/assets.js'
import type { Context } from './context.js'
import { checkVersion, Problem } from './errors.js'
import { requireAsset } from './asset-access.js'
import { checkAssetPlan } from './asset-sources.js'
import { saveAsset } from './assets.js'
import { audit } from './audit.js'

type Command = {
  asset_id: string | null
  external_id: string | null
  bind: boolean
  changes: AssetInput | AssetPatch
}
export async function applyAssetRow(tx: Tx, actor: Context, plan: Plan, row: BatchRow) {
  const schema = await checkAssetPlan(tx, actor, plan)
  const { asset_id, external_id, bind, changes } = row.command as Command
  const source_id = String(plan.parameters.source_id)
  if (asset_id) {
    const original = await requireAsset(tx, actor, asset_id, 'write', true)
    if (original.schema_id !== schema.id) throw new Problem('NOT_FOUND')
    checkVersion(original.version, Number(row.expected_version))
  }
  if (external_id) {
    const previous = await tx
      .selectFrom('asset_source_keys')
      .select('asset_id')
      .where('source_id', '=', source_id)
      .where('external_id', '=', external_id)
      .executeTakeFirst()
    if (bind ? !!previous : previous?.asset_id !== asset_id) throw new Problem('CONFLICT')
  }
  // Save both the device and its source binding inside the W5 row savepoint.
  // A concurrent claim rolls back all side effects, including audit and events.
  const result = await saveAsset(
    tx,
    actor,
    changes,
    asset_id ?? undefined,
    asset_id ? Number(row.expected_version) : undefined,
  )
  if (result.schema_id !== schema.id) throw new Problem('CONFLICT')
  if (external_id && bind) {
    const key = await tx
      .insertInto('asset_source_keys')
      .values({
        tenant_id: actor.tenant_id,
        schema_id: schema.id,
        source_id,
        external_id,
        asset_id: result.id,
      })
      .onConflict((c) => c.doNothing())
      .returning('id')
      .executeTakeFirst()
    if (!key) throw new Problem('CONFLICT')
    await audit(tx, actor, {
      target_type: 'asset',
      target_id: result.id,
      action: 'asset.source_linked',
      changes: { source_id },
    })
  }
}
