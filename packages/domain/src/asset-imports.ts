import { randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { Plan, PlannedRow } from '../../db/src/batch-schema.js'
import type { AssetSchema } from '../../contracts/src/assets.js'
import type { PageQuery } from '../../contracts/src/access.js'
import {
  assetTransferPreview,
  type AssetBulk,
  type AssetImport,
  type AssetTransferQuery,
  type AssetPlan,
  type AssetReceipt,
} from '../../contracts/src/asset-imports.js'
import { Problem, invalid } from './errors.js'
import type { Context } from './context.js'
import { paging } from './members.js'
import { getBatch, storeBatch } from './batch-store.js'
import { checkAssetPlan, checkAssetSource, requireTransfer } from './asset-sources.js'
import { normalizeImport } from './asset-import-normalize.js'
import { inspectImport, inspectBulk, type Candidate } from './asset-import-match.js'

function summary(plan: Plan): AssetReceipt {
  const { schema_id, source_id, token_id, create, update, link, unchanged, conflicts } = plan.parameters
  const state = plan.state === 'PREVIEW' && plan.expires_at.getTime() <= Date.now() ? 'EXPIRED' : plan.state
  return {
    id: plan.id,
    version: Number(plan.version),
    operation: plan.operation === 'IMPORT' ? 'IMPORT' : 'EDIT',
    schema_id: String(schema_id),
    source_id: typeof source_id === 'string' ? source_id : null,
    submitted: !!token_id,
    state,
    job_id: plan.job_id,
    created_at: plan.created_at.toISOString(),
    expires_at: plan.expires_at.toISOString(),
    total: Number(create) + Number(update) + Number(link) + Number(unchanged) + Number(conflicts),
    pending: state === 'PREVIEW' ? Number(create) + Number(update) + Number(link) : 0,
    create: Number(create),
    update: Number(update),
    link: Number(link),
    unchanged: Number(unchanged),
    conflicts: Number(conflicts),
  }
}
function ownPlans(tx: Tx, actor: Context) {
  return tx
    .selectFrom('batch_plans')
    .selectAll()
    .where('actor_id', '=', actor.user_id)
    .where(sql<boolean>`parameters->>'entity'='ASSET'`)
}
async function remember(
  tx: Tx,
  actor: Context,
  secret: string,
  schema: AssetSchema,
  items: Candidate[],
  provider?: { id: string; version: string; unmapped: string[]; tokenId?: string },
) {
  const count = (action: Candidate['preview']['action']) =>
    items.filter((row) => row.preview.action === action).length
  const rows = items.map(({ preview, command, bind, error, version }, index): PlannedRow => {
    const skip = !!error || preview.action === 'UNCHANGED'
    return {
      group_id: randomUUID(),
      execution_order: index + 1,
      project_id: schema.project_id,
      expected_version: version === null ? null : String(version),
      state: skip ? 'SKIPPED' : 'PENDING',
      error_code: error ?? (skip ? 'UNCHANGED' : null),
      command: skip
        ? null
        : { asset_id: preview.asset_id, external_id: preview.external_id, bind, changes: command },
      // W5 erases this entire object at confirmation, cancellation or expiry.
      preview: { before: {}, after: { asset: preview }, lost_fields: [], access_change: 'UNCHANGED' },
    }
  })
  const batch = await storeBatch(tx, actor, secret, provider ? 'IMPORT' : 'EDIT', rows, {
    entity: 'ASSET',
    schema_id: schema.id,
    schema_version: schema.version,
    source_id: provider?.id ?? null,
    source_version: provider ? Number(provider.version) : null,
    token_id: provider?.tokenId ?? null,
    unmapped: provider?.unmapped ?? [],
    create: count('CREATE'),
    update: count('UPDATE'),
    link: count('LINK'),
    unchanged: count('UNCHANGED'),
    conflicts: count('CONFLICT'),
  })
  // Idempotency stores only this receipt. The private preview is available
  // to the current actor through a fresh, permission-checked GET.
  return summary(await ownPlans(tx, actor).where('id', '=', batch.id).executeTakeFirstOrThrow())
}
export async function previewAssetImport(
  tx: Tx,
  actor: Context,
  secret: string,
  input: AssetImport,
  tokenId?: string,
) {
  const schema = await requireTransfer(tx, actor, input.schema_id)
  const source = await checkAssetSource(tx, actor, input.source_id, schema.id, tokenId)
  const type = schema.types.find((item) => item.id === input.type_id.toLowerCase())
  if (!type) invalid('type_id', 'NOT_FOUND')
  const { incoming, unmapped } = normalizeImport(input, type)
  const rows = await inspectImport(tx, actor, source.id, type, incoming)
  return remember(tx, actor, secret, schema, rows, {
    id: source.id,
    version: source.version,
    unmapped,
    tokenId,
  })
}
export async function previewAssetBulk(tx: Tx, actor: Context, secret: string, input: AssetBulk) {
  const schema = await requireTransfer(tx, actor, input.schema_id)
  return remember(tx, actor, secret, schema, await inspectBulk(tx, actor, schema, input))
}
export async function listAssetPlans(tx: Tx, actor: Context, secret: string, query: AssetTransferQuery) {
  const schema = await requireTransfer(tx, actor, query.schema_id)
  const page = paging(actor, secret, 'assets/transfers/' + schema.id, query),
    after = page.position<{ time: string; id: string }>()
  const plans = await ownPlans(tx, actor)
    .select(sql<string>`created_at::text`.as('time'))
    .where(sql<boolean>`parameters->>'schema_id'=${schema.id}`)
    .$if(!!after, (q) =>
      q.where(sql<boolean>`(created_at,id)<(${after!.time}::timestamptz,${after!.id}::uuid)`),
    )
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .limit(page.size + 1)
    .execute()
  const result = page.finish(plans, (row) => ({ time: row.time, id: row.id }))
  return { ...result, data: result.data.map(summary) }
}
export async function getAssetPlan(
  tx: Tx,
  actor: Context,
  secret: string,
  id: string,
  query: PageQuery,
): Promise<AssetPlan> {
  const plan = await ownPlans(tx, actor).where('id', '=', id).forShare().executeTakeFirst()
  if (!plan) throw new Problem('NOT_FOUND')
  const receipt = summary(plan)
  if (receipt.state === 'PREVIEW') await checkAssetPlan(tx, actor, plan)
  else await requireTransfer(tx, actor, receipt.schema_id)
  const batch = await getBatch(tx, actor, secret, id, query)
  const visible = batch.state === 'PREVIEW' && receipt.state === 'PREVIEW'
  const details =
    visible && batch.data.length
      ? await tx
          .selectFrom('batch_rows')
          .select(['row_number', 'preview'])
          .where('plan_id', '=', id)
          .where(
            'row_number',
            'in',
            batch.data.map((r) => r.row_number),
          )
          .execute()
      : []
  const previews = new Map(
    details.map((row) => [row.row_number, assetTransferPreview.parse(row.preview!.after.asset)]),
  )
  return {
    ...receipt,
    state: batch.state,
    pending: batch.pending,
    succeeded: batch.succeeded,
    failed: batch.failed,
    skipped: batch.skipped,
    has_more: batch.has_more,
    next_cursor: batch.next_cursor,
    unmapped: visible ? (plan.parameters.unmapped as string[]) : [],
    data: batch.data.map(({ row_number, expected_version, state, error_code }) => ({
      row_number,
      expected_version,
      state,
      error_code,
      preview: previews.get(row_number) ?? null,
    })),
  }
}
