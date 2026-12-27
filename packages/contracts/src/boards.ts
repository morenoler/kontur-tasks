import { z } from 'zod'
import {
  id,
  version,
  tenant,
  exampleId as uid,
  pageQuery,
  pageOf,
  errorCase,
  type Operation,
} from './base.js'
import { status } from './projects.js'
import { exampleIssue, issue } from './issues.js'
export const boardQuery = pageQuery.extend({ column_id: id.optional() })
const column = pageOf(issue).extend({
  id,
  name: z.string(),
  name_en: z.string(),
  count: z.int().nonnegative(),
  statuses: z.array(status),
})
const board = z.strictObject({
  id,
  version,
  name: z.string(),
  favorite: z.boolean(),
  columns: z.array(column),
})
const example = {
  favorite: false,
  id: uid,
  version: 1,
  name: 'Витрина',
  columns: [
    {
      id: uid,
      name: 'К выполнению',
      name_en: 'To do',
      count: 1,
      statuses: [exampleIssue.status],
      data: [exampleIssue],
      has_more: false,
      next_cursor: null,
    },
  ],
}
export const boardOperations: Operation[] = [
  {
    id: 'board.get',
    scope: 'project',
    method: 'GET',
    path: tenant + '/boards/{id}',
    query: boardQuery,
    response: board,
    summary: 'Открыть доступные карточки по колонкам доски',
    examples: [{ query: { column_id: uid }, result: example }, errorCase(404, 'NOT_FOUND')],
  },
]
