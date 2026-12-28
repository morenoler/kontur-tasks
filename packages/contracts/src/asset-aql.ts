import { z } from 'zod'
import { id, pageQuery, pageOf, tenant, exampleId, errorCase, type Operation } from './base.js'
import { assetSummary } from './assets.js'

const assetAqlQuery = pageQuery.extend({ schema_id: id, aql: z.string().trim().min(1).max(8192) })
export type AssetAqlQuery = z.infer<typeof assetAqlQuery>
export const assetAqlOperations: Operation[] = [
  {
    id: 'asset.search',
    scope: 'project',
    method: 'POST',
    path: tenant + '/assets/search',
    read: true,
    summary: 'Поиск видимых объектов по запросу AQL',
    request: assetAqlQuery,
    response: pageOf(assetSummary),
    examples: [
      {
        body: { schema_id: exampleId, aql: 'type = "Laptop" AND status = "AVAILABLE" AND attr.ram_gb >= 16' },
        result: { data: [], has_more: false, next_cursor: null },
      },
      errorCase(422, 'VALIDATION_ERROR'),
    ],
  },
]
