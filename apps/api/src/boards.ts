import type { z } from 'zod'
import { authorizeRank, rankIssue } from '../../../packages/domain/src/board-ranks.js'
import { requireBoard, boardList, configurationStatuses } from '../../../packages/domain/src/board-source.js'
import { boardHome, writeBoard } from '../../../packages/domain/src/board-settings.js'
import { requireProject } from '../../../packages/domain/src/permissions.js'
import type { boardQuery, RankInput, BoardInput } from '../../../packages/contracts/src/boards.js'
import { getBoard } from '../../../packages/domain/src/boards.js'
import type { Routes } from './http.js'
export function registerBoards(routes: Routes) {
  routes.tenant('board.list', ({ tx, actor, params, secret, query }) =>
    boardList(tx, actor, secret, params.id!, query as { limit?: number; cursor?: string }),
  )
  routes.tenant('board.statuses', ({ tx, actor, params, query }) =>
    configurationStatuses(tx, actor, params.id!, (query as { filter_id?: string }).filter_id ?? null),
  )
  routes.tenant(
    'board.create',
    ({ tx, actor, body }) => writeBoard(tx, actor, body as BoardInput),
    ({ tx, actor, body }) => requireProject(tx, actor, boardHome(body as BoardInput), 'board.manage'),
  )
  routes.tenant(
    'board.configure',
    ({ tx, actor, body, params, version }) => writeBoard(tx, actor, body as BoardInput, params.id!, version),
    ({ tx, actor, params }) => requireBoard(tx, actor, params.id!, 'board.manage'),
  )
  routes.tenant(
    'board.rank',
    ({ tx, actor, params, body, version }) => rankIssue(tx, actor, params.id!, body as RankInput, version),
    ({ tx, actor, params, body }) => authorizeRank(tx, actor, params.id!, body as RankInput),
  )
  routes.tenant('board.get', ({ tx, actor, params, query, secret }) =>
    getBoard(tx, actor, secret, params.id!, query as z.infer<typeof boardQuery>),
  )
}
