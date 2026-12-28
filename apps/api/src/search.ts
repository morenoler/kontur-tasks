import type { z } from 'zod'
import type { pageQuery } from '../../../packages/contracts/src/base.js'
import { searchIssues, type SearchInput } from '../../../packages/domain/src/search.js'
import {
  listGrants,
  replaceGrants,
  listFilters,
  getFilter,
  createFilter,
  updateFilter,
  deleteFilter,
  type FilterInput,
} from '../../../packages/domain/src/filters.js'
import type { FilterGrant, SubscriptionInput } from '../../../packages/contracts/src/search.js'
import {
  getDigest,
  listDigests,
  listSubscriptions,
  subscribe,
  unsubscribe,
} from '../../../packages/domain/src/subscriptions.js'
import type { Routes } from './http.js'

export function registerSearch(routes: Routes) {
  routes.tenant('search.issues', ({ tx, actor, body, secret }) =>
    searchIssues(tx, actor, secret, body as SearchInput),
  )
  routes.tenant('filter.list', ({ tx, actor, query, secret }) =>
    listFilters(tx, actor, secret, query as z.infer<typeof pageQuery>),
  )
  routes.tenant('filter.get', ({ tx, actor, params }) => getFilter(tx, actor, params.id!))
  routes.tenant('filter.create', ({ tx, actor, body }) => createFilter(tx, actor, body as FilterInput))
  routes.tenant(
    'filter.edit',
    ({ tx, actor, params, body, version }) =>
      updateFilter(tx, actor, params.id!, body as Partial<FilterInput>, version),
    ({ tx, actor, params }) => getFilter(tx, actor, params.id!),
  )
  routes.tenant('filter.grants', ({ tx, actor, params, query, secret }) =>
    listGrants(tx, actor, params.id!, secret, query as z.infer<typeof pageQuery>),
  )
  routes.tenant('filter.share', ({ tx, actor, params, body, version }) =>
    replaceGrants(tx, actor, params.id!, (body as { grants: FilterGrant[] }).grants, version),
  )
  routes.tenant('filter.subscriptions', ({ tx, actor, params, query, secret }) =>
    listSubscriptions(tx, actor, params.id!, secret, query as z.infer<typeof pageQuery>),
  )
  routes.tenant(
    'filter.subscribe',
    ({ tx, actor, params, body }) => subscribe(tx, actor, params.id!, body as SubscriptionInput),
    ({ tx, actor, params }) => getFilter(tx, actor, params.id!),
  )
  routes.tenant('filter.unsubscribe', ({ tx, actor, params, version }) =>
    unsubscribe(tx, actor, params.id!, version),
  )
  routes.tenant('digest.list', ({ tx, actor, query, secret }) =>
    listDigests(tx, actor, secret, query as z.infer<typeof pageQuery>),
  )
  routes.tenant('digest.get', ({ tx, actor, params }) => getDigest(tx, actor, params.id!))
  // A completed DELETE has no response body. The command key is scoped to the user who owned the filter.
  routes.tenant('filter.delete', ({ tx, actor, params, version }) =>
    deleteFilter(tx, actor, params.id!, version),
  )
}
