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
export const rankInput = z.strictObject({
  issue_id: id,
  before_issue_id: id.nullable().optional(),
  in_backlog: z.boolean(),
})
export type RankInput = z.infer<typeof rankInput>
const position = z.strictObject({
  board_id: id,
  version,
  issue_id: id,
  before_issue_id: id.nullable(),
  in_backlog: z.boolean(),
})
const move = { issue_id: uid, in_backlog: false }
export const boardOperations: Operation[] = [
  {
    id: 'board.rank',
    method: 'PUT',
    path: tenant + '/boards/{id}/rank',
    scope: 'project',
    summary: 'Переставить карточку на доске без перехода и изменения приоритета',
    match: true,
    request: rankInput,
    response: position,
    examples: [
      { body: move, result: { ...move, board_id: uid, version: 2, before_issue_id: null } },
      errorCase(412, 'STALE_VERSION'),
    ],
  },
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
