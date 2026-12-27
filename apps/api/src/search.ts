import type { z } from 'zod'
import type { pageQuery } from '../../../packages/contracts/src/base.js'
import { searchIssues, type SearchInput } from '../../../packages/domain/src/search.js'
import {
  listFilters,
  getFilter,
  createFilter,
  updateFilter,
  deleteFilter,
  type FilterInput,
} from '../../../packages/domain/src/filters.js'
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
  // A completed DELETE has no response body. The command key is scoped to the user who owned the filter.
  routes.tenant('filter.delete', ({ tx, actor, params, version }) =>
    deleteFilter(tx, actor, params.id!, version),
  )
}
